package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/store"
	"go.mau.fi/whatsmeow/store/sqlstore"
	"go.mau.fi/whatsmeow/types"
	waLog "go.mau.fi/whatsmeow/util/log"
	"time"
)

// isDeletedDeviceError reports whether a Whatsmeow connect/session error stems
// from a previously deleted or logged-out device instance.
func isDeletedDeviceError(err error) bool {
	if err == nil {
		return false
	}
	lower := strings.ToLower(err.Error())
	return strings.Contains(lower, "deleted device")
}

// wipeSessionFiles deletes the SQLite session file and its WAL/SHM sidecars while
// preserving unrelated files (such as wa_config.json or broadcast targets).
func wipeSessionFiles(dbPath string) error {
	trimmed := strings.TrimSpace(dbPath)
	if trimmed == "" || strings.HasPrefix(trimmed, "file::memory:") {
		return nil
	}

	candidates := []string{
		trimmed,
		trimmed + "-wal",
		trimmed + "-shm",
	}
	var firstErr error
	for _, target := range candidates {
		if err := os.Remove(target); err != nil && !os.IsNotExist(err) && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

// newConfiguredClient constructs and wires one Whatsmeow client with retry cache
// and server event handling. Single source of truth for startup and session resets.
func (s *WAServer) newConfiguredClient(device *store.Device) *whatsmeow.Client {
	client := whatsmeow.NewClient(device, waLog.Noop)
	client.UseRetryMessageStore = true
	client.AutoTrustIdentity = true
	client.EnableAutoReconnect = true
	client.InitialAutoReconnect = true
	client.AutomaticMessageRerequestFromPhone = true
	client.GetMessageForRetry = func(requester, to types.JID, id types.MessageID) *waE2E.Message {
		if s.retryCache == nil {
			return nil
		}
		recovered := s.retryCache.Lookup(requester, to, id, func(jid types.JID) []types.JID {
			ctxLookup, cancelLookup := context.WithTimeout(context.Background(), 2*time.Second)
			defer cancelLookup()
			return resolveAliasJIDs(ctxLookup, client, jid)
		})
		if recovered != nil {
			s.addLog(fmt.Sprintf("Melayani retry enkripsi E2EE pesan %s untuk device %s", id, requester.String()))
		}
		return recovered
	}
	client.AddEventHandler(s.handleEvent)
	return client
}

func (s *WAServer) openSQLiteContainer(ctx context.Context) (*sqlstore.Container, error) {
	if s.dbPath != "" && !strings.HasPrefix(s.dbPath, "file::memory:") {
		dir := filepath.Dir(s.dbPath)
		if dir != "" && dir != "." {
			_ = os.MkdirAll(dir, 0755)
		}
	}
	dsn := s.dbPath
	if !strings.HasPrefix(dsn, "file:") {
		dsn = fmt.Sprintf("file:%s?_pragma=foreign_keys(1)", filepath.ToSlash(s.dbPath))
	}
	return sqlstore.New(ctx, "sqlite", dsn, waLog.Noop)
}

// resetAndReinitSession tears down any active/deleted Whatsmeow client & SQLite container,
// optionally wipes stale wa_session.db* files (preserving wa_config.json), and initializes
// a brand-new un-deleted store.Device ready for QR pairing.
func (s *WAServer) resetAndReinitSession(ctx context.Context, wipeDB bool) error {
	s.sessionResetMu.Lock()
	defer s.sessionResetMu.Unlock()

	s.mu.Lock()
	oldClient := s.client
	oldContainer := s.container
	s.client = nil
	s.device = nil
	s.container = nil
	s.state = StateDisconnected
	s.latestQR = ""
	s.groupsCache = nil
	s.mu.Unlock()

	if oldClient != nil {
		oldClient.Disconnect()
	}
	if oldContainer != nil {
		_ = oldContainer.Close()
	}

	if wipeDB {
		if err := wipeSessionFiles(s.dbPath); err != nil {
			s.addLog(fmt.Sprintf("Catatan pembersihan file sesi lama: %v", err))
		}
	}

	container, err := s.openSQLiteContainer(ctx)
	if err != nil {
		s.addLog(fmt.Sprintf("Gagal membuka database sesi SQLite: %v", err))
		return err
	}

	var device *store.Device
	if wipeDB {
		// Clean up any fallback records if file removal raced on Windows locks, then mint a fresh device.
		if existing, listErr := container.GetAllDevices(ctx); listErr == nil {
			for _, dev := range existing {
				_ = dev.Delete(ctx)
			}
		}
		device = container.NewDevice()
	} else {
		device, err = container.GetFirstDevice(ctx)
		if err != nil {
			_ = container.Close()
			s.addLog(fmt.Sprintf("Gagal memuat device dari database: %v", err))
			return err
		}
	}

	client := s.newConfiguredClient(device)

	s.mu.Lock()
	s.container = container
	s.device = device
	s.client = client
	s.state = StateDisconnected
	s.mu.Unlock()

	return nil
}

func (s *WAServer) recoverFromLoggedOut() {
	s.mu.RLock()
	alreadyLoggingOut := s.isLoggingOut
	s.mu.RUnlock()
	if alreadyLoggingOut {
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	if err := s.resetAndReinitSession(ctx, true); err != nil {
		s.addLog(fmt.Sprintf("Gagal menyiapkan sesi baru setelah logout HP: %v", err))
		return
	}

	s.addLog("Sesi lama dibersihkan otomatis. Membuat QR Code baru...")
	_ = s.startConnection(ctx)
}
