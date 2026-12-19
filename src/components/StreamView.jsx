import React, { useState, useEffect, useRef } from 'react';
import { BROADCAST_CHANNEL } from '../store/AppContext';
import { useOutputTextScale, scaleCss } from '../utils/outputTextScale';

/**
 * StreamView — fullscreen stream output window.
 *
 * Designed to be screen-shared into Zoom, Teams, OBS, etc.
 * Receives:
 *  - An output window's mediaSourceId via IPC/BroadcastChannel → captures that
 *    output's own rendered content (not a camera) via getUserMedia desktop capture
 *  - Lower-third overlay data → shows text bar at bottom
 *  - Blackout flag → full black overlay
 */
export default function StreamView() {
  const ts = useOutputTextScale();
  const [mediaSourceId, setMediaSourceId] = useState(null);
  const [sourceLabel, setSourceLabel] = useState('');
  const [captureError, setCaptureError] = useState('');
  const [lowerThird, setLowerThird] = useState({ active: false, text: '', label: '', source: '' });
  const [isBlackout, setIsBlackout] = useState(false);
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const isElectron = !!window.electronAPI;

  // ── IPC / BroadcastChannel listeners ───────────────────────────────────────
  useEffect(() => {
    const applyConfig = (config) => {
      console.log('[StreamView] 📡 Received config:', {
        mediaSourceId: config?.mediaSourceId,
        label: config?.label,
        sourceType: config?.sourceType,
      });
      setMediaSourceId(config?.mediaSourceId || null);
      setSourceLabel(config?.label || '');
    };
    if (isElectron) {
      console.log('[StreamView] Using Electron IPC');
      const offs = [
        window.electronAPI.onReceiveStreamConfig(applyConfig),
        window.electronAPI.onReceiveLowerThird((data) => setLowerThird(data)),
        window.electronAPI.onReceiveBlackout((v) => setIsBlackout(v)),
      ];
      return () => offs.forEach(f => f());
    } else {
      console.log('[StreamView] Using BroadcastChannel');
      const channel = new BroadcastChannel(BROADCAST_CHANNEL);
      channel.onmessage = (e) => {
        const { type, payload } = e.data || {};
        console.log('[StreamView] BroadcastChannel message:', type, payload);
        if (type === 'stream-config') applyConfig(payload);
        if (type === 'lower-third') setLowerThird(payload);
        if (type === 'blackout') setIsBlackout(payload);
      };
      // Request initial state on mount
      channel.postMessage({ type: 'state-request', payload: null });
      return () => channel.close();
    }
  }, [isElectron]);

  // ── Output-window capture ─────────────────────────────────────────────────
  useEffect(() => {
    let active = true;

    async function startCapture() {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(t => t.stop());
        streamRef.current = null;
      }
      if (!mediaSourceId) {
        console.log('[StreamView] startCapture: no mediaSourceId, skipping');
        return;
      }
      if (!isElectron) {
        console.log('[StreamView] startCapture: not Electron, showing error');
        setCaptureError('Output capture is only available in the desktop app.');
        return;
      }

      console.log('[StreamView] 📺 Starting capture with mediaSourceId:', mediaSourceId);
      try {
        setCaptureError('');
        let stream;
        let usedConstraint = null;
        try {
          // Try modern constraint syntax first
          const modernConstraint = {
            audio: false,
            video: {
              mandatory: {
                chromeMediaSource: 'desktop',
                chromeMediaSourceId: mediaSourceId,
              },
            },
          };
          console.log('[StreamView]   Trying modern constraint:', JSON.stringify(modernConstraint));
          stream = await navigator.mediaDevices.getUserMedia(modernConstraint);
          usedConstraint = 'modern';
          console.log('[StreamView]   ✓ Modern constraint succeeded, constraint used:', usedConstraint);
        } catch (legacyErr) {
          // Fallback: try sourceId constraint (older Electron versions)
          const legacyConstraint = {
            audio: false,
            video: {
              sourceId: mediaSourceId,
            },
          };
          console.warn('[StreamView]   ✗ Modern constraint failed:', legacyErr.message);
          console.log('[StreamView]   Trying legacy constraint:', JSON.stringify(legacyConstraint));
          stream = await navigator.mediaDevices.getUserMedia(legacyConstraint);
          usedConstraint = 'legacy';
          console.log('[StreamView]   ✓ Legacy constraint succeeded');
        }
        if (!active) {
          console.log('[StreamView] Component unmounted, stopping stream');
          stream.getTracks().forEach(t => t.stop());
          return;
        }

        const tracks = stream.getVideoTracks();
        console.log('[StreamView] ✓ Stream acquired, video tracks:', tracks.length);
        if (tracks.length > 0) {
          const track = tracks[0];
          const capabilities = track.getCapabilities?.() || {};
          const settings = track.getSettings?.() || {};

          // Check if this is a desktop-capture (output window) or a camera
          const isCamera = track.label?.toLowerCase().includes('camera') ||
                           track.label?.toLowerCase().includes('webcam') ||
                           track.label?.toLowerCase().includes('emeet');
          const isDesktopCapture = track.label?.includes('window') ||
                                   track.label?.includes('screen') ||
                                   !isCamera;

          console.log('[StreamView]   ⚠ Track details:');
          console.log('[StreamView]     Label:', track.label);
          console.log('[StreamView]     Type:', isCamera ? 'CAMERA 📷' : isDesktopCapture ? 'DESKTOP/WINDOW 🖥' : 'UNKNOWN');
          console.log('[StreamView]     State:', track.readyState);
          console.log('[StreamView]     Settings:', settings);
          console.log('[StreamView]     Capabilities:', { width: capabilities.width, height: capabilities.height });

          if (isCamera) {
            console.warn('[StreamView]   ❌ WARNING: Got CAMERA instead of desktop-capture! mediaSourceId may be invalid or constraint is not working.');
          }
        }

        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          console.log('[StreamView] ✓ Video element srcObject set');
        }
      } catch (err) {
        if (!active) return;
        console.error('[StreamView] ✗ Capture error:', err.message);
        setCaptureError(err.message || 'Could not start video source. Ensure the output window is open.');
      }
    }

    startCapture();
    return () => {
      active = false;
      streamRef.current?.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    };
  }, [mediaSourceId, isElectron]);

  const showLowerThird = lowerThird?.active && lowerThird?.text;

  return (
    <div style={{
      width: '100vw', height: '100vh',
      background: '#000',
      position: 'relative', overflow: 'hidden',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      fontFamily: 'system-ui, sans-serif',
    }}>

      {/* Draggable strip for macOS titleBarStyle:'hidden' traffic-light area */}
      {window.electronAPI?.platform === 'darwin' && (
        <div style={{
          position: 'absolute', top: 0, left: 0, right: 0, height: 28,
          WebkitAppRegion: 'drag', zIndex: 10, pointerEvents: 'none',
        }} />
      )}

      {/* ── Captured output feed ──────────────────────────────────────────── */}
      {mediaSourceId && !captureError && (
        <video
          ref={videoRef}
          autoPlay
          muted
          playsInline
          style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }}
        />
      )}

      {/* ── No-source placeholder ────────────────────────────────────────── */}
      {(!mediaSourceId || captureError) && (
        <div style={{ textAlign: 'center', color: 'rgba(255,255,255,0.25)', userSelect: 'none' }}>
          <div style={{ fontSize: 64, marginBottom: 16 }}>📡</div>
          <div style={{ fontSize: 18, fontWeight: 500 }}>Stream View</div>
          <div style={{ fontSize: 12, marginTop: 8, color: 'rgba(255,255,255,0.15)', maxWidth: 340, lineHeight: 1.6 }}>
            {captureError
              ? `Capture error: ${captureError}`
              : 'Select a video source in the Stream panel, then share this window in Zoom or OBS.'}
          </div>
        </div>
      )}
      {mediaSourceId && sourceLabel && !captureError && (
        <div style={{ position: 'absolute', top: 12, left: 12, fontSize: 11, color: 'rgba(255,255,255,0.35)', zIndex: 5 }}>
          {sourceLabel}
        </div>
      )}

      {/* ── Lower-third overlay ───────────────────────────────────────────── */}
      <div style={{
        position: 'absolute', bottom: 0, left: 0, right: 0,
        padding: '64px 56px 40px',
        background: 'linear-gradient(to top, rgba(0,0,0,0.88) 0%, rgba(0,0,0,0.55) 60%, transparent 100%)',
        transition: 'opacity 0.45s ease, transform 0.45s ease',
        opacity: showLowerThird ? 1 : 0,
        transform: showLowerThird ? 'translateY(0)' : 'translateY(16px)',
        pointerEvents: 'none',
        zIndex: 40,
      }}>
        {/* Accent bar */}
        <div style={{
          width: 4, height: '100%',
          position: 'absolute', left: 40, top: 0, bottom: 0,
          background: 'linear-gradient(to bottom, transparent, #4f8ef7 40%, #4f8ef7 80%, transparent)',
          opacity: showLowerThird ? 0.85 : 0,
          transition: 'opacity 0.45s ease',
        }} />

        {lowerThird.label && (
          <div style={{
            fontSize: scaleCss(15, ts), fontWeight: 700, color: '#7cb9fa',
            fontFamily: 'Georgia, serif', marginBottom: 6,
            textShadow: '0 1px 6px rgba(0,0,0,0.9)',
            letterSpacing: '0.5px', textTransform: 'uppercase',
          }}>
            {lowerThird.label}
          </div>
        )}

        <div style={{
          fontSize: scaleCss(28, ts), color: '#ffffff', fontFamily: 'Georgia, serif',
          lineHeight: 1.5, textShadow: '0 2px 8px rgba(0,0,0,0.95)',
          maxWidth: '80%',
        }}>
          {lowerThird.text}
        </div>

        {lowerThird.source && (
          <div style={{
            fontSize: scaleCss(15, ts), color: 'rgba(255,255,255,0.6)',
            fontFamily: 'Georgia, serif', marginTop: 6,
            fontStyle: 'italic', textShadow: '0 1px 4px rgba(0,0,0,0.9)',
          }}>
            {lowerThird.source}
          </div>
        )}
      </div>

      {/* ── Blackout overlay ──────────────────────────────────────────────── */}
      <div style={{
        position: 'absolute', inset: 0,
        background: '#000',
        opacity: isBlackout ? 1 : 0,
        transition: 'opacity 0.3s ease',
        pointerEvents: isBlackout ? 'auto' : 'none',
        zIndex: 90,
      }} />
    </div>
  );
}
