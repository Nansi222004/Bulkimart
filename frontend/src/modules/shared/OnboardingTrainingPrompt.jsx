import React, { useEffect, useState } from 'react';
import { apiUrl } from '../../utils/api';

/**
 * Training prompt for approved sellers and riders who still owe compulsory training (not shown while registering).
 * Appears only when the server's training status says so (showGate); "Skip for now" hides it for a day.
 */
export default function OnboardingTrainingPrompt({ audience, token }) {
  const [videos, setVideos] = useState(null);
  const error = '';
  const [open, setOpen] = useState(true);
  const [playing, setPlaying] = useState(null);

  useEffect(() => {
    let active = true;
    const get = async (path) => {
      const response = await fetch(apiUrl(path), { headers: { Authorization: `Bearer ${token}` } });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.success) throw new Error(body.message || 'Training videos could not be loaded.');
      return body.data;
    };
    get(`/api/training/${audience}/status`)
      .then(async (status) => {
        if (!status?.showGate) { if (active) setVideos([]); return; }
        const list = await get(`/api/training/${audience}`);
        if (active) setVideos(Array.isArray(list) ? list : []);
      })
      // Never block anyone on a failed load.
      .catch(() => { if (active) setVideos([]); });
    return () => { active = false; };
  }, [audience, token]);

  if (videos?.length === 0 && !error) return null;
  if (!open) return null;
  const close = () => {
    setPlaying(null); setOpen(false);
    fetch(apiUrl(`/api/training/${audience}/skip`), { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {});
  };
  const youtubeEmbed = playing?.youtubeId ? `https://www.youtube.com/embed/${playing.youtubeId}?autoplay=1&rel=0` : null;

  return (
    <div role="presentation" style={styles.backdrop}>
      <section role="dialog" aria-modal="true" aria-labelledby="onboarding-training-title" style={styles.dialog}>
        <div style={styles.topline}>WELCOME TO BULKIMART</div>
        <h2 id="onboarding-training-title" style={styles.title}>Start with your training</h2>
        <p style={styles.copy}>Please watch the training videos before you start. If you skip for now, we will remind you tomorrow.</p>
        {videos === null ? <p style={styles.muted}>Loading training videos…</p> : error ? <p role="alert" style={styles.error}>{error}</p> : null}
        {playing ? (
          <div style={styles.player}>
            {youtubeEmbed ? <iframe title={playing.title} src={youtubeEmbed} allow="autoplay; encrypted-media; picture-in-picture" allowFullScreen style={styles.frame} />
              : playing.videoUrl ? <video src={playing.videoUrl} controls autoPlay style={styles.frame} />
                : <a href={playing.watchUrl} target="_blank" rel="noreferrer">Open training video</a>}
            <button type="button" onClick={() => setPlaying(null)} style={styles.backButton}>Back to videos</button>
          </div>
        ) : videos?.length ? (
          <div style={styles.list}>
            {videos.map((video) => (
              <button type="button" key={video._id} onClick={() => setPlaying(video)} style={styles.videoRow}>
                {video.thumbnailUrl ? <img src={video.thumbnailUrl} alt="" style={styles.thumbnail} /> : <span style={styles.playIcon}>▶</span>}
                <span style={styles.videoText}><strong>{video.title}</strong><small style={styles.videoTextSmall}>{video.description || video.topic || 'Training video'}</small></span>
                <span aria-hidden="true" style={styles.playLabel}>Watch ›</span>
              </button>
            ))}
          </div>
        ) : null}
        <div style={styles.actions}>
          <button type="button" onClick={close} style={styles.skip}>Skip for now</button>
          {playing ? <button type="button" onClick={close} style={styles.primary}>I watched the video — continue</button> : null}
        </div>
      </section>
    </div>
  );
}

const styles = {
  backdrop: { position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(8, 20, 38, .68)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 },
  dialog: { width: 'min(620px, 100%)', maxHeight: 'min(86vh, 760px)', overflowY: 'auto', background: '#fff', borderRadius: 20, padding: '28px clamp(20px, 5vw, 40px)', boxShadow: '0 24px 80px rgba(0,0,0,.28)' },
  topline: { color: '#147d8c', fontSize: 11, fontWeight: 800, letterSpacing: 1.4 },
  title: { margin: '8px 0', color: '#13263e', fontSize: 27 },
  copy: { margin: '0 0 20px', color: '#526174', lineHeight: 1.55 },
  muted: { color: '#68778a' }, error: { color: '#a32222' },
  list: { display: 'grid', gap: 10, margin: '16px 0' },
  videoRow: { display: 'flex', alignItems: 'center', gap: 12, width: '100%', border: '1px solid #e0e7ee', borderRadius: 12, background: '#fff', padding: 10, textAlign: 'left', cursor: 'pointer' },
  thumbnail: { width: 92, height: 54, objectFit: 'cover', borderRadius: 7, background: '#12263e' },
  playIcon: { width: 92, height: 54, display: 'grid', placeItems: 'center', borderRadius: 7, background: '#12263e', color: '#fff' },
  videoText: { display: 'grid', gap: 4, minWidth: 0, flex: 1, color: '#13263e' },
  videoTextSmall: { color: '#64748b' }, playLabel: { color: '#147d8c', fontSize: 13, fontWeight: 700, whiteSpace: 'nowrap' },
  player: { margin: '16px 0' }, frame: { display: 'block', width: '100%', aspectRatio: '16 / 9', border: 0, background: '#000', borderRadius: 10 },
  backButton: { marginTop: 8, border: 0, background: 'transparent', color: '#147d8c', fontWeight: 700, cursor: 'pointer' },
  actions: { display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 12, marginTop: 18 },
  skip: { border: 0, background: 'transparent', color: '#526174', padding: '11px 14px', fontWeight: 700, cursor: 'pointer' },
  primary: { border: 0, borderRadius: 10, background: '#147d8c', color: '#fff', padding: '12px 16px', fontWeight: 800, cursor: 'pointer' },
  reopen: { position: 'fixed', zIndex: 9999, right: 18, bottom: 18, border: 0, borderRadius: 999, background: '#147d8c', color: '#fff', padding: '12px 18px', fontWeight: 800, boxShadow: '0 5px 20px rgba(0,0,0,.2)', cursor: 'pointer' },
};
