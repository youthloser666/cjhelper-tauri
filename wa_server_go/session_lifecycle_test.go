package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestIsDeletedDeviceError(t *testing.T) {
	if isDeletedDeviceError(nil) {
		t.Fatal("expected nil error to return false")
	}
	if !isDeletedDeviceError(errors.New("invalid use of deleted device")) {
		t.Fatal("expected exact whatsmeow deleted device error to return true")
	}
	if !isDeletedDeviceError(errors.New("INVALID USE OF DELETED DEVICE")) {
		t.Fatal("expected case-insensitive match to return true")
	}
	if isDeletedDeviceError(errors.New("context deadline exceeded")) {
		t.Fatal("expected network timeout not to be treated as deleted device error")
	}
}

func TestWipeSessionFilesPreservesConfigAndGroups(t *testing.T) {
	tempDir := t.TempDir()
	dbPath := filepath.Join(tempDir, "wa_session.db")
	walPath := dbPath + "-wal"
	shmPath := dbPath + "-shm"
	configPath := filepath.Join(tempDir, "wa_config.json")

	for _, p := range []string{dbPath, walPath, shmPath, configPath} {
		if err := os.WriteFile(p, []byte("test-data"), 0644); err != nil {
			t.Fatalf("failed to seed %s: %v", p, err)
		}
	}

	if err := wipeSessionFiles(dbPath); err != nil {
		t.Fatalf("wipeSessionFiles failed: %v", err)
	}

	for _, removed := range []string{dbPath, walPath, shmPath} {
		if _, err := os.Stat(removed); !os.IsNotExist(err) {
			t.Fatalf("expected %s to be deleted", removed)
		}
	}
	if _, err := os.Stat(configPath); err != nil {
		t.Fatalf("expected saved config %s to be preserved, got %v", configPath, err)
	}
}

func TestResetAndReinitSessionProducesFreshUnpairedDevicesConsecutively(t *testing.T) {
	tempDir := t.TempDir()
	dbPath := filepath.Join(tempDir, "wa_session.db")
	server := NewWAServer(0, dbPath)
	ctx := context.Background()

	if err := server.initClient(ctx); err != nil {
		t.Fatalf("initial initClient failed: %v", err)
	}
	firstClient := server.client
	firstDevice := server.device
	if firstClient == nil || firstDevice == nil {
		t.Fatal("expected initial client and device to be initialized")
	}

	// Simulate two back-to-back resets (e.g., deleted device + Reset / Scan Ulang).
	for i := 0; i < 2; i++ {
		if err := server.resetAndReinitSession(ctx, true); err != nil {
			t.Fatalf("reset cycle %d failed: %v", i+1, err)
		}
		if server.client == nil || server.device == nil {
			t.Fatalf("cycle %d produced nil client/device", i+1)
		}
		if server.client == firstClient || server.device == firstDevice {
			t.Fatalf("cycle %d reused old client/device pointer instead of minting fresh instance", i+1)
		}
		if server.device.ID != nil {
			t.Fatalf("cycle %d expected fresh unpaired Device.ID == nil, got %v", i+1, server.device.ID)
		}
		firstClient = server.client
		firstDevice = server.device
	}

	_ = server.container.Close()
}

func TestHandleLogoutWhileOfflineReplacesDeletedDeviceAndHandleShutdownTriggersHook(t *testing.T) {
	tempDir := t.TempDir()
	dbPath := filepath.Join(tempDir, "wa_session.db")
	server := NewWAServer(0, dbPath)
	ctx := context.Background()

	if err := server.initClient(ctx); err != nil {
		t.Fatalf("initClient failed: %v", err)
	}
	oldDevice := server.device

	req := httptest.NewRequest(http.MethodPost, "/logout", nil)
	rec := httptest.NewRecorder()
	server.handleLogout(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK from /logout, got %d", rec.Code)
	}
	if server.device == nil || server.device == oldDevice {
		t.Fatal("expected /logout to replace device instance synchronously before reconnect")
	}

	shutdownTriggered := false
	server.shutdownFn = func() { shutdownTriggered = true }

	reqDown := httptest.NewRequest(http.MethodPost, "/shutdown", nil)
	recDown := httptest.NewRecorder()
	server.handleShutdown(recDown, reqDown)

	if recDown.Code != http.StatusOK {
		t.Fatalf("expected 200 OK from /shutdown, got %d", recDown.Code)
	}
	var payload map[string]bool
	if err := json.NewDecoder(recDown.Body).Decode(&payload); err != nil || !payload["ok"] {
		t.Fatalf("expected ok:true JSON response, got %v (err=%v)", payload, err)
	}
	if !shutdownTriggered {
		t.Fatal("expected /shutdown handler to invoke shutdownFn hook")
	}
}
