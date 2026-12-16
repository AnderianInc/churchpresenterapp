import React, { useRef, useEffect } from 'react';
import CameraBackground from './CameraBackground';
import { videoFitStyle, videoContainerStyle, imageBackgroundSize } from '../utils/videoFit';
import { useOutputTextScale, scaleCss } from '../utils/outputTextScale';

/**
 * Shared slide preview panel used by both StageView and ConfidenceMonitor.
 *
 * @param {object}  slide        - Slide payload with .lines, .item, .chords, etc.
 * @param {boolean} isBlackout   - Show solid black instead of content.
 * @param {string}  label        - Badge text shown in the label bar (e.g. "Current").
 * @param {string}  accent       - CSS colour used for the label bar accent line.
 * @param {boolean} dimmed       - Reduced opacity mode for the "Next" panel.
 * @param {string}  flex         - CSS flex value for the outer container (default '1').
 */
export function SlideCanvas({ slide, isBlackout = false, label, accent, dimmed = false, flex = '1', videoRef }) {
  const ts = useOutputTextScale();
  const effectiveBg = slide?.background || slide?.item?.background;
  const bgType  = effectiveBg?.type;
  const bgValue = effectiveBg?.value;

  // Rewrite file:// → media:// for byte-range video streaming in Electron output windows
  const videoSrc = bgType === 'video' && bgValue
    ? (window.electronAPI ? bgValue.replace(/^file:/, 'media:') : bgValue)
    : null;

  // Internal ref for the dimmed/next preview — we need to explicitly pause it
  // because changing autoPlay={false} on an already-playing element does nothing.
  const dimmedVideoRef = useRef(null);
  useEffect(() => {
    if (!dimmed) return;
    const v = dimmedVideoRef.current;
    if (!v) return;
    v.muted = true;
    v.pause();
    const keepPaused = () => v.pause();
    v.addEventListener('canplay', keepPaused);
    v.addEventListener('play', keepPaused);
    return () => {
      v.removeEventListener('canplay', keepPaused);
      v.removeEventListener('play', keepPaused);
    };
  }, [dimmed, videoSrc]);

  const textColor  = slide?.item?.textColor  || '#ffffff';
  const fontFamily = slide?.item?.fontFamily || 'Georgia';
  const textOpacity = dimmed ? 0.55 : 1;

  const resolvedBg = isBlackout
    ? '#000'
    : bgType === 'color'
      ? (bgValue || '#0d1117')
      : (dimmed ? '#0a0c12' : '#0d1117');

  return (
    <div style={{
      flex,
      display: 'flex', flexDirection: 'column',
      overflow: 'hidden', position: 'relative',
      background: resolvedBg,
      ...(bgType === 'video' ? videoContainerStyle(effectiveBg) : null),
    }}>
      {/* Background image */}
      {bgType === 'image' && bgValue && !isBlackout && (
        <div style={{
          position: 'absolute', inset: 0,
          backgroundImage: `url(${bgValue})`,
          backgroundSize: imageBackgroundSize(effectiveBg), backgroundPosition: 'center',
          backgroundRepeat: 'no-repeat',
          filter: `brightness(${(effectiveBg.brightness || 0.4) * (dimmed ? 0.55 : 1)})`,
          zIndex: 0,
        }} />
      )}

      {/* Background video — autoPlay only for the live (non-dimmed) panel */}
      {bgType === 'video' && videoSrc && !isBlackout && (
        <video
          ref={dimmed ? dimmedVideoRef : videoRef}
          muted
          loop={!dimmed}
          playsInline
          preload="metadata"
          src={videoSrc}
          style={{
            ...videoFitStyle(effectiveBg),
            filter: `brightness(${dimmed ? 0.25 : 0.4})`,
            zIndex: 0,
          }}
        />
      )}

      {/* Live camera background — real feed for current, static placeholder when dimmed
          (the "Next" panel never needs its own camera stream open) */}
      {bgType === 'camera' && bgValue && !isBlackout && (
        dimmed ? (
          <div style={{
            position: 'absolute', inset: 0, background: '#0a0d14',
            display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
            gap: 4, color: 'rgba(255,255,255,0.35)', zIndex: 0,
          }}>
            <span style={{ fontSize: 20 }}>📷</span>
            <span style={{ fontSize: 10 }}>{effectiveBg.name || 'Live Camera'}</span>
          </div>
        ) : (
          <div style={{ position: 'absolute', inset: 0, zIndex: 0 }}>
            <CameraBackground deviceId={bgValue} brightness={effectiveBg.brightness ?? 1} />
          </div>
        )
      )}

      {/* YouTube background — iframe for current, thumbnail for dimmed */}
      {bgType === 'youtube' && bgValue && !isBlackout && (
        <>
          {!dimmed ? (
            <iframe
              src={`https://www.youtube-nocookie.com/embed/${bgValue}?autoplay=0&mute=1&loop=1&playlist=${bgValue}&controls=0&disablekb=1&modestbranding=1&playsinline=1&iv_load_policy=3&enablejsapi=1`}
              style={{
                position: 'absolute', inset: 0, width: '100%', height: '100%',
                border: 'none', pointerEvents: 'none', zIndex: 0,
              }}
              allow="autoplay; encrypted-media"
              title="YouTube background"
            />
          ) : (
            <div style={{
              position: 'absolute', inset: 0,
              backgroundImage: `url(https://img.youtube.com/vi/${bgValue}/hqdefault.jpg)`,
              backgroundSize: 'cover', backgroundPosition: 'center',
              filter: 'brightness(0.25)',
              zIndex: 0,
            }} />
          )}
          <div style={{ position: 'absolute', inset: 0, background: `rgba(0,0,0,${dimmed ? 0.6 : 0.45})`, zIndex: 0 }} />
        </>
      )}

      {/* Slide content */}
      <div style={{
        flex: 1,
        display: 'flex', flexDirection: 'column',
        alignItems: 'center', justifyContent: 'center',
        padding: '6% 8%', textAlign: 'center',
        position: 'relative', zIndex: 1, overflow: 'hidden',
      }}>
        {isBlackout ? (
          <div style={{ color: 'rgba(255,255,255,0.15)', fontSize: 13 }}>BLACKOUT</div>
        ) : slide ? (
          <>
            <div style={{
              fontSize: scaleCss('clamp(16px, 2.8vw, 40px)', ts),
              color: textColor, fontFamily, lineHeight: 1.55,
              whiteSpace: 'pre-line',
              textShadow: '0 2px 12px rgba(0,0,0,0.8)',
              maxWidth: '92%',
              textAlign: slide.textAlign || 'center',
              opacity: textOpacity,
            }}>
              {slide.lines}
            </div>
            {slide.chords && !dimmed && (
              <div style={{
                marginTop: 16, width: '90%', padding: '10px 14px',
                background: 'rgba(0,0,0,0.45)', borderRadius: 8,
                border: '1px solid rgba(255,255,255,0.1)',
              }}>
                <pre style={{
                  margin: 0, fontSize: scaleCss('clamp(10px, 1.2vw, 15px)', ts),
                  color: 'rgba(255,220,100,0.9)', fontFamily: 'monospace',
                  lineHeight: 1.8, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
                }}>{slide.chords}</pre>
              </div>
            )}
          </>
        ) : (
          <div style={{ color: 'rgba(255,255,255,0.12)', textAlign: 'center' }}>
            {dimmed
              ? <span style={{ fontSize: 12 }}>No next slide</span>
              : <><div style={{ fontSize: 36, marginBottom: 8 }}>✝</div><div style={{ fontSize: 12 }}>Waiting for content</div></>
            }
          </div>
        )}
      </div>

      {/* Label bar */}
      <div style={{
        flexShrink: 0, padding: '4px 10px',
        background: 'rgba(0,0,0,0.55)', borderTop: `1px solid ${accent}33`,
        display: 'flex', alignItems: 'center', gap: 6, zIndex: 2, position: 'relative',
      }}>
        <span style={{
          fontSize: 8, fontWeight: 700, letterSpacing: '1.2px',
          textTransform: 'uppercase', color: accent, fontFamily: 'Inter, sans-serif',
        }}>{label}</span>
        {slide?.label && (
          <span style={{ fontSize: 9, color: 'rgba(255,255,255,0.35)', fontFamily: 'Inter, sans-serif' }}>
            {slide.label}
          </span>
        )}
        {slide?.item?.title && (
          <span style={{
            fontSize: 9, color: 'rgba(255,255,255,0.25)', fontFamily: 'Inter, sans-serif',
            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginLeft: 'auto',
          }}>
            {slide.item.title}
          </span>
        )}
      </div>
    </div>
  );
}
