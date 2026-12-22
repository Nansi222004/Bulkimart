import React, { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from './AppText';
import AppButton from './AppButton';
import AppInput from './AppInput';
import { useToast } from './Toast';
import * as deliveryApi from '../services/delivery.api';
import { colors, radius, spacing, type } from '../theme';

/**
 * The rider rates the customer after a shop delivery or a parcel (POST /api/delivery/customer-ratings).
 * Private: the customer never sees it; the team uses it to spot customers who cause trouble for riders.
 * Keys match backend CUSTOMER_RATING_TAGS.
 */
export const CUSTOMER_RATING_TAGS = [
  ['quick_handover', 'Quick handover'],
  ['polite', 'Polite and helpful'],
  ['not_ready', 'Order or parcel was not ready'],
  ['kept_waiting', 'Kept me waiting'],
  ['not_reachable', 'Did not answer calls'],
  ['wrong_address', 'Wrong or unclear address'],
  ['rude', 'Rude behaviour'],
  ['asked_off_app', 'Asked to deal outside the app'],
];
const STAR_TEXT = ['', 'Very bad', 'Bad', 'Okay', 'Good', 'Excellent'];
const GOOD_TAGS = ['quick_handover', 'polite'];
// Reasons that fit the chosen stars: praise for 4-5, problems for 1-3. An off-app deal is reported at any rating.
const tagsFor = (stars) => CUSTOMER_RATING_TAGS.filter(([key]) => key === 'asked_off_app' || (stars >= 4) === GOOD_TAGS.includes(key));

/** The rating form. `job`: { kind: 'order'|'parcel', id, label? }. onDone(rating) after saving; onSkip to close. */
export function RateCustomerCard({ job, onDone, onSkip, title = 'Rate the customer' }) {
  const toast = useToast();
  const [stars, setStars] = useState(0);
  const [tags, setTags] = useState([]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const toggle = (key) => setTags((t) => (t.includes(key) ? t.filter((x) => x !== key) : [...t, key]));
  const submit = async () => {
    if (!stars || busy) return;
    setBusy(true); setError('');
    try {
      await deliveryApi.rateCustomer({ kind: job.kind, id: job.id, rating: stars, tags, ...(note.trim() ? { note: note.trim() } : {}) });
      toast.show('Thanks for rating. It stays private.', 'success');
      onDone?.(stars);
    } catch (e) {
      // Already rated or too late: nothing more to do here.
      if (e.status === 409 || e.status === 404) { toast.show(e.message); onDone?.(null); return; }
      setError(e.message || 'Could not save the rating. Try again.');
    } finally { setBusy(false); }
  };
  return (
    <View style={styles.card}>
      <Text style={type.heading}>{title}</Text>
      <Text style={type.small}>{job.label ? `${job.label} · ` : ''}Only BulkiMart sees this. The customer is never told.</Text>
      <View style={styles.stars} accessibilityRole="radiogroup">
        {[1, 2, 3, 4, 5].map((n) => (
          <Pressable key={n} onPress={() => { setStars(n); setTags((t) => t.filter((k) => tagsFor(n).some(([key]) => key === k))); }} hitSlop={6} accessibilityRole="radio" accessibilityState={{ selected: stars === n }} accessibilityLabel={`${n} star${n > 1 ? 's' : ''}`}>
            <Text style={[styles.star, n <= stars && styles.starOn]}>★</Text>
          </Pressable>
        ))}
      </View>
      {stars ? <Text style={[type.label, styles.center]}>{STAR_TEXT[stars]}</Text> : null}
      {stars ? (
        <View style={styles.tags}>
          {tagsFor(stars).map(([key, label]) => (
            <Pressable key={key} onPress={() => toggle(key)} accessibilityRole="checkbox" accessibilityState={{ checked: tags.includes(key) }} style={[styles.tag, tags.includes(key) && styles.tagOn]}>
              <Text style={[styles.tagText, tags.includes(key) && styles.tagTextOn]}>{label}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {stars ? <AppInput label="Anything else? (optional)" value={note} onChangeText={(t) => setNote(t.slice(0, 300))} multiline /> : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <View style={styles.row}>
        {onSkip ? <AppButton title="Skip" variant="ghost" style={styles.flex} disabled={busy} onPress={onSkip} /> : null}
        <AppButton title="Submit rating" style={styles.flex2} loading={busy} disabled={!stars} onPress={submit} />
      </View>
    </View>
  );
}

/** The same form as a bottom sheet (after a shop delivery, and from History). */
export function RateCustomerSheet({ job, onClose }) {
  return (
    <Modal visible={Boolean(job)} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <View style={styles.backdrop}>
        <ScrollView style={styles.sheet} contentContainerStyle={styles.sheetContent} keyboardShouldPersistTaps="handled">
          {job ? <RateCustomerCard job={job} onDone={onClose} onSkip={onClose} title={job.kind === 'parcel' ? 'Rate the sender' : 'How was the customer?'} /> : null}
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  flex2: { flex: 2 },
  row: { flexDirection: 'row', gap: spacing.sm },
  center: { textAlign: 'center' },
  card: { gap: spacing.sm, padding: spacing.md, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.white },
  stars: { flexDirection: 'row', justifyContent: 'center', gap: spacing.md, paddingVertical: spacing.xs },
  star: { fontSize: 38, color: colors.border },
  starOn: { color: '#f5a623' },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  tag: { paddingHorizontal: spacing.md, paddingVertical: 8, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.white },
  tagOn: { backgroundColor: colors.primaryDark, borderColor: colors.primaryDark },
  tagText: { fontSize: 13, color: colors.text },
  tagTextOn: { color: colors.white },
  error: { color: colors.error },
  backdrop: { flex: 1, backgroundColor: 'rgba(11,20,36,0.55)', justifyContent: 'flex-end' },
  sheet: { maxHeight: '90%', backgroundColor: colors.white, borderTopLeftRadius: 18, borderTopRightRadius: 18 },
  sheetContent: { padding: spacing.lg, paddingBottom: spacing.xxl },
});
