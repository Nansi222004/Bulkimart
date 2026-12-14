import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Image, Pressable, StyleSheet, View } from 'react-native';
import { Text } from '../../components/AppText';
import AppButton from '../../components/AppButton';
import Screen from '../../components/Screen';
import { LoadingView } from '../../components/StateViews';
import { getTrainingStatus, getTrainingVideos, skipTraining } from '../../services/training.api';
import { colors, radius, spacing, type } from '../../theme';

const BEFORE_REGISTRATION = 'setting up your delivery profile';
const BEFORE_APP = 'taking orders';

/**
 * Compulsory training for new accounts. Admin marks videos "Compulsory" (backend training.controller.js).
 * Shown before registration and, until finished, when an approved account opens the app (TrainingGate).
 * A video counts once it has played to the end (TrainingPlayerScreen). "Skip for now" hides this for a day.
 * When there is nothing to watch (finished, skipped, no compulsory videos, or an older account)
 * it moves straight on. A network failure never locks anyone out: "Skip for now" always works.
 */
export const TrainingGateContext = createContext(null);

export default function TrainingPromptScreen({ navigation }) {
  const gate = useContext(TrainingGateContext);
  const [state, setState] = useState({ loading: true, error: '', videos: [] });
  const [busy, setBusy] = useState(false);
  const left = useRef(false);
  // Before registration this continues to the form; inside the app it opens the app.
  const finish = useCallback(() => {
    if (left.current) return;
    left.current = true;
    if (gate) gate.onFinish();
    else navigation.replace('Onboarding');
  }, [gate, navigation]);

  const load = useCallback(async () => {
    try {
      const [status, videos] = await Promise.all([getTrainingStatus(), getTrainingVideos()]);
      if (!status?.showGate) { finish(); return; }
      setState({ loading: false, error: '', videos: videos || [] });
    } catch (e) {
      setState((s) => ({ ...s, loading: false, error: e.message || 'Could not load the training videos.' }));
    }
  }, [finish]);
  // Loads on open and again on every return from the player, so a video watched to the end is ticked.
  useEffect(() => navigation.addListener('focus', load), [navigation, load]);
  useEffect(() => { load(); }, [load]);

  const skip = async () => {
    setBusy(true);
    try { await skipTraining(); } catch { /* offline: still let them in; the screen comes back next time */ }
    setBusy(false);
    finish();
  };
  const retry = () => { setState((s) => ({ ...s, loading: true, error: '' })); load(); };

  if (state.loading) return <LoadingView message="Loading your training videos…" />;
  const required = state.videos.filter((v) => v.required);
  const optional = state.videos.filter((v) => !v.required);
  const done = required.filter((v) => v.watched).length;
  const row = (video) => (
    <Pressable
      key={video._id}
      onPress={() => navigation.navigate('TrainingPlayer', { video })}
      style={styles.row}
      accessibilityRole="button"
      accessibilityLabel={`Play ${video.title}`}
    >
      <View style={styles.thumbnail}>
        {video.thumbnailUrl ? <Image source={{ uri: video.thumbnailUrl }} style={StyleSheet.absoluteFill} /> : <Text style={styles.play}>▶</Text>}
      </View>
      <View style={styles.videoCopy}>
        <Text style={styles.videoTitle}>{video.title}</Text>
        <Text style={type.small} numberOfLines={2}>{video.description || video.topic || 'Training video'}</Text>
        {video.watched
          ? <Text style={styles.watched}>✓ Watched</Text>
          : video.required ? <Text style={styles.required}>Compulsory</Text> : null}
      </View>
      <Text style={styles.watch}>{video.watched ? 'Again ›' : 'Watch ›'}</Text>
    </Pressable>
  );

  return (
    <Screen edges={['top', 'bottom']} contentStyle={styles.content}>
      <View style={styles.hero}>
        <Text style={styles.icon}>🎓</Text>
        <Text style={type.heading}>Complete your training</Text>
        <Text style={[type.small, styles.center]}>
          Watch these short videos to the end before {gate ? BEFORE_APP : BEFORE_REGISTRATION}. You can skip for now; we will remind you tomorrow.
        </Text>
        {required.length ? <Text style={styles.progress}>{done} of {required.length} compulsory videos watched</Text> : null}
      </View>
      {state.error ? <Text style={styles.error}>{state.error}</Text> : null}
      {state.error ? <AppButton title="Retry" variant="outline" onPress={retry} /> : null}
      {required.map(row)}
      {optional.length ? <Text style={styles.section}>More videos (optional)</Text> : null}
      {optional.map(row)}
      <AppButton title="Skip for now" variant="outline" loading={busy} onPress={skip} style={styles.skip} />
    </Screen>
  );
}

/**
 * For the signed-in app: 'checking' while asking the server, 'training' when this account still has
 * compulsory videos to watch (and has not skipped today), else 'open'. A failed check opens the app.
 */
export function useTrainingGate() {
  const [phase, setPhase] = useState('checking');
  useEffect(() => {
    let live = true;
    getTrainingStatus()
      .then((s) => { if (live) setPhase(s?.showGate ? 'training' : 'open'); })
      .catch(() => { if (live) setPhase('open'); });
    return () => { live = false; };
  }, []);
  const finish = useCallback(() => setPhase('open'), []);
  return { phase, finish };
}

const styles = StyleSheet.create({
  content: { flexGrow: 1, gap: spacing.sm },
  hero: { alignItems: 'center', gap: spacing.sm, marginBottom: spacing.md, marginTop: spacing.md },
  icon: { fontSize: 42 },
  center: { textAlign: 'center' },
  progress: { fontSize: 13, fontWeight: '800', color: colors.primaryDark },
  section: { marginTop: spacing.md, fontSize: 13, fontWeight: '800', color: colors.textSecondary },
  error: { color: colors.error },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.sm, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md },
  thumbnail: { width: 88, height: 54, borderRadius: radius.sm, backgroundColor: colors.deepBlue, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  play: { color: colors.white, fontSize: 18 },
  videoCopy: { flex: 1, gap: 2 },
  videoTitle: { color: colors.text, fontSize: 14, fontWeight: '800' },
  watched: { fontSize: 12, fontWeight: '800', color: colors.success },
  required: { fontSize: 12, fontWeight: '800', color: colors.orangeDark },
  watch: { color: colors.primaryDark, fontWeight: '800' },
  skip: { marginTop: spacing.md },
});
