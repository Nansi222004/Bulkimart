import React, { useState } from 'react';
import { Image, Pressable, StyleSheet, View } from 'react-native';
import { launchImageLibrary } from 'react-native-image-picker';
import { launchCameraDisclosed } from '../../services/disclosure';
import { Text } from '../../components/AppText';
import Card from '../../components/Card';
import AppButton from '../../components/AppButton';
import AppInput from '../../components/AppInput';
import KeyValueRow from '../../components/KeyValueRow';
import { InlineNotice } from '../../components/StateViews';
import { checkPickedFile } from '../../components/DocumentPhotoField';
import * as deliveryApi from '../../services/delivery.api';
import { colors, radius, spacing, type } from '../../theme';

/**
 * QA #45: what a rider changes themselves, at once — profile photo, emergency contact and preferred language
 * (PUT /api/delivery/profile/details). Bank details are separate (BankChangeCard): they need an admin's check.
 */
export const LANGUAGES = [
  ['en', 'English'], ['hi', 'हिन्दी Hindi'], ['mr', 'मराठी Marathi'], ['gu', 'ગુજરાતી Gujarati'], ['bn', 'বাংলা Bengali'], ['pa', 'ਪੰਜਾਬੀ Punjabi'],
  ['ta', 'தமிழ் Tamil'], ['te', 'తెలుగు Telugu'], ['kn', 'ಕನ್ನಡ Kannada'], ['ml', 'മലയാളം Malayalam'], ['or', 'ଓଡ଼ିଆ Odia'],
];
const languageName = (code) => LANGUAGES.find(([c]) => c === code)?.[1] || 'Not chosen';
const photoOptions = { mediaType: 'photo', quality: 0.7, maxWidth: 800, maxHeight: 800, includeBase64: false, saveToPhotos: false };

export default function PersonalDetailsCard({ profile: p, onSaved, toast }) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [form, setForm] = useState({ name: '', phone: '', relation: '', language: '' });
  if (p?.status !== 'approved') return null;
  const contact = p.emergencyContact?.phone ? p.emergencyContact : null;

  const start = () => {
    setForm({ name: contact?.name || '', phone: contact?.phone || '', relation: contact?.relation || '', language: p.preferredLanguage || '' });
    setError(''); setEditing(true);
  };

  const save = async () => {
    const phone = form.phone.replace(/\D/g, '');
    const hasContact = form.name.trim() || phone;
    if (hasContact && form.name.trim().length < 2) { setError('Enter the emergency contact’s name.'); return; }
    if (hasContact && !/^[6-9]\d{9}$/.test(phone)) { setError('Enter a 10-digit mobile number for the emergency contact.'); return; }
    setBusy('save'); setError('');
    try {
      await deliveryApi.updateProfileDetails({
        emergencyContact: hasContact ? { name: form.name.trim(), phone, relation: form.relation.trim() } : null,
        preferredLanguage: form.language || undefined,
      });
      await onSaved?.();
      setEditing(false);
      toast?.show('Your details are saved.', 'success');
    } catch (e) { setError(e.message || 'Your details could not be saved.'); }
    finally { setBusy(''); }
  };

  const pickPhoto = (camera) => {
    const handle = async (result) => {
      if (result?.didCancel) return;
      if (result?.errorCode) { toast?.show('Could not open the camera or gallery. Check app permissions.', 'error'); return; }
      const asset = result?.assets?.[0];
      const problem = checkPickedFile(asset);
      if (problem) { toast?.show(problem, 'error'); return; }
      setBusy('photo');
      try {
        await deliveryApi.updateProfileDetails({ photo: { uri: asset.uri, name: asset.fileName || 'profile.jpg', type: asset.type || 'image/jpeg' } });
        await onSaved?.();
        toast?.show('Profile photo updated.', 'success');
      } catch (e) { toast?.show(e.message || 'Your photo could not be uploaded.', 'error'); }
      finally { setBusy(''); }
    };
    if (camera) launchCameraDisclosed({ ...photoOptions, cameraType: 'front' }, handle);
    else launchImageLibrary({ ...photoOptions, selectionLimit: 1 }, handle);
  };

  return (
    <Card title="Personal details">
      <View style={styles.photoRow}>
        {p.profilePhotoUrl ? <Image source={{ uri: p.profilePhotoUrl }} style={styles.photo} accessibilityLabel="Your profile photo" />
          : <View style={[styles.photo, styles.photoEmpty]}><Text style={styles.initial}>{String(p.name || 'R').charAt(0).toUpperCase()}</Text></View>}
        <View style={styles.flex}>
          <Text style={type.small}>Customers and shops see this photo when you arrive.</Text>
          <View style={styles.row}>
            <AppButton small variant="outline" title="Take photo" style={styles.flex} loading={busy === 'photo'} onPress={() => pickPhoto(true)} />
            <AppButton small variant="outline" title="Gallery" style={styles.flex} disabled={busy === 'photo'} onPress={() => pickPhoto(false)} />
          </View>
        </View>
      </View>

      {!editing ? <>
        <KeyValueRow label="Emergency contact" value={contact ? `${contact.name}${contact.relation ? ` (${contact.relation})` : ''} · ${contact.phone}` : 'Not added'} />
        <KeyValueRow label="App language" value={languageName(p.preferredLanguage)} />
        <AppButton small variant="outline" title="Edit details" onPress={start} />
      </> : <>
        <Text style={type.label}>Emergency contact</Text>
        <AppInput label="Name" value={form.name} maxLength={60} onChangeText={(t) => setForm((s) => ({ ...s, name: t }))} />
        <AppInput label="Mobile number" value={form.phone} keyboardType="phone-pad" maxLength={10}
          onChangeText={(t) => setForm((s) => ({ ...s, phone: t.replace(/\D/g, '').slice(0, 10) }))} hint="Someone we can call if something happens to you on a delivery." />
        <AppInput label="Relation" value={form.relation} maxLength={30} placeholder="Father, wife, friend…" onChangeText={(t) => setForm((s) => ({ ...s, relation: t }))} />
        <Text style={type.label}>App language</Text>
        <View style={styles.chips} accessibilityRole="radiogroup">
          {LANGUAGES.map(([code, name]) => (
            <Pressable key={code} onPress={() => setForm((s) => ({ ...s, language: code }))} accessibilityRole="radio" accessibilityState={{ selected: form.language === code }}
              style={[styles.chip, form.language === code && styles.chipActive]}>
              <Text style={[styles.chipText, form.language === code && styles.chipTextActive]}>{name}</Text>
            </Pressable>
          ))}
        </View>
        <Text style={type.small}>Used when Bulkimart's team calls or messages you. The app itself is in English for now.</Text>
        {error ? <InlineNotice tone="error">{error}</InlineNotice> : null}
        <View style={styles.row}>
          <AppButton title="Save" style={styles.flex} loading={busy === 'save'} onPress={save} />
          <AppButton title="Cancel" variant="outline" style={styles.flex} disabled={busy === 'save'} onPress={() => setEditing(false)} />
        </View>
      </>}
    </Card>
  );
}

const styles = StyleSheet.create({
  photoRow: { flexDirection: 'row', gap: spacing.md, alignItems: 'center', marginBottom: spacing.sm },
  photo: { width: 72, height: 72, borderRadius: 36, backgroundColor: colors.surface },
  photoEmpty: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.aquaLight },
  initial: { fontSize: 28, fontWeight: '800', color: colors.deepBlue },
  row: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
  flex: { flex: 1 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginVertical: spacing.sm },
  chip: { minHeight: 40, paddingHorizontal: spacing.md, justifyContent: 'center', borderRadius: radius.pill, borderWidth: 1.5, borderColor: colors.border, backgroundColor: colors.white },
  chipActive: { borderColor: colors.primaryDark, backgroundColor: colors.aquaLight },
  chipText: { fontSize: 14, fontWeight: '600', color: colors.text },
  chipTextActive: { color: colors.deepBlue },
});
