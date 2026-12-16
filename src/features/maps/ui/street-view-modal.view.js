import { createModalController } from '../../../shared/ui/modal-controller.js';
import { bindSegmentedControl, setSegmentedControlValue } from '../../../shared/ui/segmented-control.js';
import { getElementById, setTextContent } from '../../../shared/utils/dom-helpers.js';
import {
  buildExternalStreetViewUrl,
  buildStreetViewEmbedUrl,
  normalizeStreetViewCoords,
} from '../logic/street-view-service.js';

/**
 * Mounts and controls the Street View / Satellite preview modal (`#modal-street-view`).
 * Resolves the nearest Street View panorama ID prior to rendering so uncovered spots never show a black box.
 */
export function mountStreetViewModalView({ tauriBridge }) {
  const modalEl = getElementById('modal-street-view');
  if (!modalEl) {
    return { open: () => {}, close: () => {}, destroy: () => {} };
  }

  const titleEl = getElementById('sv-modal-title');
  const coordsEl = getElementById('sv-modal-coords');
  const modeGroup = getElementById('sv-mode-group');
  const btnOpenExternal = getElementById('btn-sv-open-external');
  const btnErrorExternal = getElementById('btn-sv-error-external');
  const btnFallbackSat = getElementById('btn-sv-fallback-sat');
  const noticeEl = getElementById('sv-fallback-notice');
  const iframeEl = getElementById('sv-iframe');
  const loaderEl = getElementById('sv-iframe-loader');
  const errorEl = getElementById('sv-iframe-error');

  let currentCoords = null;
  let currentMode = 'pano';
  let resolvedPanoMeta = null;
  let activeRequestSeq = 0;

  function showNotice(message = '') {
    if (!noticeEl) return;
    if (message) {
      noticeEl.textContent = message;
      noticeEl.classList.remove('hidden');
    } else {
      noticeEl.textContent = '';
      noticeEl.classList.add('hidden');
    }
  }

  function showSatelliteView(noticeMessage = '') {
    if (!currentCoords || !iframeEl) return;
    currentMode = 'sat';
    setSegmentedControlValue(modeGroup, 'sat');
    if (errorEl) errorEl.classList.add('hidden');
    if (loaderEl) loaderEl.classList.remove('hidden');
    showNotice(noticeMessage);
    iframeEl.src = buildStreetViewEmbedUrl(currentCoords.lat, currentCoords.lon, 'sat');
  }

  async function showPanoramaView({ autoFallbackToSat = false } = {}) {
    if (!currentCoords || !iframeEl) return;
    const requestSeq = ++activeRequestSeq;

    currentMode = 'pano';
    setSegmentedControlValue(modeGroup, 'pano');
    if (errorEl) errorEl.classList.add('hidden');
    showNotice('');

    if (!resolvedPanoMeta) {
      if (loaderEl) loaderEl.classList.remove('hidden');
      try {
        const res = await tauriBridge?.resolveStreetViewPano?.(currentCoords.lat, currentCoords.lon);
        if (requestSeq !== activeRequestSeq) return;
        resolvedPanoMeta = res && res.found && res.pano_id ? res : { found: false, pano_id: '' };
      } catch (_err) {
        if (requestSeq !== activeRequestSeq) return;
        resolvedPanoMeta = { found: false, pano_id: '' };
      }
    }

    if (resolvedPanoMeta?.found && resolvedPanoMeta.pano_id) {
      const panoLat = Number.isFinite(Number(resolvedPanoMeta.lat))
        ? resolvedPanoMeta.lat
        : currentCoords.lat;
      const panoLon = Number.isFinite(Number(resolvedPanoMeta.lon))
        ? resolvedPanoMeta.lon
        : currentCoords.lon;
      if (loaderEl) loaderEl.classList.remove('hidden');
      iframeEl.src = buildStreetViewEmbedUrl(panoLat, panoLon, 'pano', {
        panoId: resolvedPanoMeta.pano_id,
      });
      return;
    }

    if (loaderEl) loaderEl.classList.add('hidden');
    if (autoFallbackToSat) {
      showSatelliteView(
        'Street View belum tersedia dalam radius 500 m — dialihkan ke Satellite View (klik Open in Browser ↗ untuk cek manual).'
      );
    } else if (errorEl) {
      iframeEl.src = 'about:blank';
      errorEl.classList.remove('hidden');
    }
  }

  function loadIframe(mode) {
    if (mode === 'sat') {
      showSatelliteView('');
    } else {
      showPanoramaView({ autoFallbackToSat: false });
    }
  }

  function handleIframeLoad() {
    if (loaderEl) loaderEl.classList.add('hidden');
  }

  function handleIframeError() {
    if (loaderEl) loaderEl.classList.add('hidden');
    if (errorEl) errorEl.classList.remove('hidden');
  }

  function handleFallbackSatClick() {
    showSatelliteView('');
  }

  async function openExternal() {
    if (!currentCoords) return;
    const url = buildExternalStreetViewUrl(currentCoords.lat, currentCoords.lon);
    try {
      await tauriBridge.openExternalUrl(url);
    } catch (err) {
      console.warn('Failed to open external Street View URL:', err);
    }
  }

  iframeEl?.addEventListener('load', handleIframeLoad);
  iframeEl?.addEventListener('error', handleIframeError);
  btnOpenExternal?.addEventListener('click', openExternal);
  btnErrorExternal?.addEventListener('click', openExternal);
  btnFallbackSat?.addEventListener('click', handleFallbackSatClick);

  const unbindSeg = bindSegmentedControl(modeGroup, (selectedMode) => {
    loadIframe(selectedMode);
  });

  const modalController = createModalController(modalEl, {
    onClose() {
      activeRequestSeq += 1;
      resolvedPanoMeta = null;
      if (iframeEl) iframeEl.src = 'about:blank';
      if (loaderEl) loaderEl.classList.add('hidden');
      if (errorEl) errorEl.classList.add('hidden');
      showNotice('');
    },
  });

  function open(lat, lon, title = '') {
    const normalized = normalizeStreetViewCoords(lat, lon, title);
    if (!normalized) return;

    activeRequestSeq += 1;
    resolvedPanoMeta = null;
    currentCoords = normalized;
    setTextContent(titleEl, normalized.title);
    setTextContent(coordsEl, normalized.coordsLabel);
    modalController.open();
    showPanoramaView({ autoFallbackToSat: true });
  }

  return {
    open,
    close: () => modalController.close(),
    destroy() {
      unbindSeg();
      iframeEl?.removeEventListener('load', handleIframeLoad);
      iframeEl?.removeEventListener('error', handleIframeError);
      btnOpenExternal?.removeEventListener('click', openExternal);
      btnErrorExternal?.removeEventListener('click', openExternal);
      btnFallbackSat?.removeEventListener('click', handleFallbackSatClick);
      modalController.destroy();
    },
  };
}
