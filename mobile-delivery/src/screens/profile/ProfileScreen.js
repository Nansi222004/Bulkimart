import React, { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Text } from '../../components/AppText';
import Screen from '../../components/Screen';
import Card from '../../components/Card';
import AppButton from '../../components/AppButton';
import AppInput from '../../components/AppInput';
import KeyValueRow from '../../components/KeyValueRow';
import StatusPill from '../../components/StatusPill';
import { InlineNotice } from '../../components/StateViews';
import { useAuth } from '../../context/AuthContext';
import { useDuty } from '../../context/DutyContext';
import { useToast } from '../../components/Toast';
import * as deliveryApi from '../../services/delivery.api';
import { getCurrentPoint } from '../../services/geo';
import { capitalize, formatDate, maskAccount, partnerCode, ratingSummary } from '../../utils/format';
import { isValidPincodeList, parsePincodes } from '../../utils/riderDocuments';
import { profileHasLicence } from '../../utils/useVehicleTypes';
import { partnerStatusLabel } from '../../utils/status';
import { deliveryCounts } from '../../utils/deliveryCounts';
import VehicleChangeCard from './VehicleChangeCard';
import HelpCard from './HelpCard';
import NotificationsCard from './NotificationsCard';
import PersonalDetailsCard from './PersonalDetailsCard';
import BankChangeCard from './BankChangeCard';
import AccountPasswordCard from '../../components/AccountPasswordCard';
import { colors, spacing, type } from '../../theme';
import { showAlert } from '../../components/AppDialog';

/** Whole days until the driving licence expires, when that is within the next 30 days; otherwise null. */
const licenceDaysLeft = (p) => {
  if (!profileHasLicence(p) || !p?.drivingLicense?.expiryDate) return null;
  const end = new Date(p.drivingLicense.expiryDate);
  if (Number.isNaN(end.getTime())) return null;
  const today = new Date(); today.setHours(0, 0, 0, 0); end.setHours(0, 0, 0, 0);
  const days = Math.round((end - today) / 86400000);
  return days >= 0 && days <= 30 ? days : null;
};

/**
 * Profile (web DeliveryProfilePage). Read from GET /api/delivery/me.
 * Editable after approval, as on the server: delivery pincodes (PUT /service-area, versioned)
 * and base location (PUT /location). Licence, Aadhaar and vehicle are locked after
 * approval (vehicle: Change vehicle; bank: BankChangeCard, checked by an admin — QA #45). KYC documents are never displayed;
 * the app only says whether each one is on file. Bank numbers show the last four digits only.
 */
// A saved base location in words. Older records may hold raw coordinates as the address: never show those.
const COORDS = /^\s*-?\d{1,3}\.\d+\s*,\s*-?\d{1,3}\.\d+\s*$/;
const readableBase = (base) => {
  const text = [base.address, base.landmark].filter((p) => p && !COORDS.test(p)).join(', ');
  return text || (base.source === 'gps' ? 'Current location (pinned on the map)' : 'Location saved');
};

export default function ProfileScreen({ navigation }) {
  const { profile, refreshProfile, signOut } = useAuth();
  const duty = useDuty();
  const toast = useToast();
  const p = profile || {};
  const rating = ratingSummary(p);
  const [refreshing, setRefreshing] = useState(false);
  const [sos, setSos] = useState('112');
  const [editingZones, setEditingZones] = useState(false);
  const [zones, setZones] = useState('');
  const [zoneVersion, setZoneVersion] = useState(null);
  const [zoneError, setZoneError] = useState('');
  const [zoneConflict, setZoneConflict] = useState(false);
  const [busy, setBusy] = useState('');

  useEffect(() => {
    deliveryApi.getHelpline().then((h) => { if (h?.sosEmergencyNumber) setSos(String(h.sosEmergencyNumber)); }).catch(() => {});
  }, []);

  const onRefresh = async () => { setRefreshing(true); await Promise.allSettled([refreshProfile(), duty.loadSummary()]); setRefreshing(false); };

  const [zonesAtOpen, setZonesAtOpen] = useState([]);
  const openZones = () => { setZones((p.zones || []).join(', ')); setZonesAtOpen(p.zones || []); setZoneVersion(p.__v); setZoneError(''); setZoneConflict(false); setEditingZones(true); };
  const sameZones = (a = [], b = []) => a.length === b.length && a.every((v, i) => String(v) === String(b[i]));
  const saveZones = async () => {
    const entries = parsePincodes(zones);
    if (!isValidPincodeList(entries)) {
      const bad = entries.find((v) => !/^\d{6}$/.test(v));
      setZoneError(bad ? `"${bad}" is not a valid 6-digit pincode.` : 'Enter 1 to 50 valid 6-digit pincodes, separated by commas.');
      return;
    }
    setBusy('zones'); setZoneError('');
    try {
      // The profile version also moves with live location pings and order activity, not only
      // pincode edits. On a 409, reload; if the saved pincodes are still the ones this editor
      // started from, nobody else changed them, so retry with the fresh version.
      let version = zoneVersion;
      for (let attempt = 0; ; attempt += 1) {
        try { await deliveryApi.saveServiceArea(entries, version); break; } catch (e) {
          if (e.status !== 409 || attempt >= 2) throw e;
          const fresh = await refreshProfile();
          if (!fresh.ok || !sameZones(fresh.profile?.zones, zonesAtOpen)) throw e;
          version = fresh.profile.__v; setZoneVersion(version);
        }
      }
      await refreshProfile();
      setEditingZones(false);
      toast.show('Service area saved. These pincodes apply to new offers.', 'success');
    } catch (e) {
      setZoneError(e.message || 'Could not save your service area.');
      setZoneConflict(e.status === 409);
    } finally { setBusy(''); }
  };

  const updateBase = async () => {
    setBusy('base');
    const fix = await getCurrentPoint({ ask: true });
    if (!fix.ok) { setBusy(''); toast.show(fix.message, 'error'); return; }
    let a = {};
    try { a = (await deliveryApi.reverseGeocode(fix.point.lat, fix.point.lng, fix.point.accuracy)) || {}; } catch { /* coordinates alone are accepted */ }
    try {
      await deliveryApi.saveBaseLocation({ lat: fix.point.lat, lng: fix.point.lng, accuracy: fix.point.accuracy, source: 'gps',
        address: a.address || '', city: a.city || '', state: a.state || '', pincode: a.pincode || '' });
      await refreshProfile();
      toast.show('Base location updated.', 'success');
    } catch (e) { toast.show(e.message || 'Could not save location.', 'error'); }
    finally { setBusy(''); }
  };

  const deleteAccount = () => showAlert('Delete account?', 'Active deliveries, returns or pending earnings block deletion. This cannot be undone.', [
    { text: 'Keep account', style: 'cancel' },
    { text: 'Delete', style: 'destructive', onPress: async () => {
      setBusy('delete');
      try { const body = await deliveryApi.deleteAccount(); toast.show(body?.message || 'Account deleted.'); await signOut(); }
      catch (e) { toast.show(e.message || 'Could not delete your account.', 'error'); setBusy(''); }
    } },
  ]);

  const base = p.baseLocation || {};
  const onFile = (v) => (v ? 'On file' : 'Missing');

  return (
    <Screen edges={[]} refreshing={refreshing} onRefresh={onRefresh}>
      <Card>
        <Text style={type.title}>{p.name || 'Rider'}</Text>
        <Text style={type.small}>Partner ID {partnerCode(p._id)} · +91 {p.phone || '—'}</Text>
        <View style={styles.row}>
          <StatusPill tone={p.status === 'approved' ? 'success' : 'warning'} label={partnerStatusLabel(p.status)} />
          <StatusPill tone={duty.online ? 'success' : 'neutral'} label={duty.online ? 'Online' : 'Offline'} />
        </View>
        <KeyValueRow label="Customer rating" value={`${rating.value} (${rating.count})`} />
        <KeyValueRow label="Total deliveries" value={(() => {
          const c = deliveryCounts(p, duty.summary);
          return c.parcels > 0 ? `${c.total} (${c.ordersAndReturns} orders & returns · ${c.parcels} parcels)` : String(c.total);
        })()} />
      </Card>

      {duty.licenseExpired ? <InlineNotice tone="error">Your driving licence expired on {formatDate(p.drivingLicense?.expiryDate)}. Renew it, then add the new expiry date under Change vehicle (or ask support) before going online.</InlineNotice>
        : licenceDaysLeft(p) !== null ? <InlineNotice tone="warning">Your driving licence expires on {formatDate(p.drivingLicense.expiryDate)} ({licenceDaysLeft(p) === 0 ? 'today' : `in ${licenceDaysLeft(p)} day${licenceDaysLeft(p) === 1 ? '' : 's'}`}). Renew it and update it under Change vehicle so you can keep going online.</InlineNotice> : null}

      <PersonalDetailsCard profile={p} onSaved={refreshProfile} toast={toast} />

      <Card title="Vehicle and documents">
        <KeyValueRow label="Vehicle" value={p.vehicleTypeInfo?.label || capitalize(p.vehicleType) || '—'} />
        <KeyValueRow label="Vehicle number" value={p.vehicleNo || '—'} />
        {profileHasLicence(p) ? <KeyValueRow label="Driving licence" value={p.drivingLicense?.no ? `${p.drivingLicense.no} · valid until ${formatDate(p.drivingLicense.expiryDate)}` : '—'} /> : null}
        {profileHasLicence(p) ? <KeyValueRow label="Licence photo" value={onFile(p.drivingLicense?.url)} /> : null}
        <KeyValueRow label="Aadhaar" value={p.aadhaar?.number || '—'} />
        <KeyValueRow label="Aadhaar photos" value={onFile(p.aadhaar?.frontUrl && p.aadhaar?.backUrl)} />
        <Text style={type.small}>You can change your vehicle below. Other documents are locked after approval; to change them, raise a support ticket.</Text>
        <VehicleChangeCard profile={p} onSaved={refreshProfile} toast={toast} />
        {p.status === 'approved' ? <AppButton small variant="outline" title="Vehicle documents (RC, insurance…)" onPress={() => navigation.navigate('VehicleDocuments')} /> : null}
      </Card>

      <Card title="Delivery pincodes">
        <Text style={type.body}>{p.zones?.length ? p.zones.join(', ') : 'None set'}</Text>
        {/^\d{6}$/.test(String(base.pincode || '')) && p.zones?.length && !p.zones.includes(String(base.pincode)) ? (
          <InlineNotice tone="warning">Your base location is in pincode {base.pincode}, which is not in your delivery pincodes. Add it if you deliver around your base, or you may miss nearby orders.</InlineNotice>
        ) : null}
        {!editingZones ? <AppButton small variant="outline" title="Edit service area" onPress={openZones} /> : (
          <>
            <AppInput label="Pincodes" value={zones} onChangeText={setZones} multiline keyboardType="numbers-and-punctuation"
              hint="Every pincode you can serve, separated by commas. Keep existing ones if you still cover them." error={zoneError} />
            <View style={styles.row}>
              <AppButton title="Save" style={styles.flex} loading={busy === 'zones'} disabled={zoneConflict} onPress={saveZones} />
              <AppButton title="Cancel" variant="outline" style={styles.flex} onPress={() => setEditingZones(false)} />
            </View>
            {zoneConflict ? <AppButton small variant="ghost" title="Your profile changed — reload and edit again" onPress={async () => { await refreshProfile(); setEditingZones(false); }} /> : null}
          </>
        )}
      </Card>

      <Card title="Base location">
        {base.address || base.city || base.lat != null ? (
          <>
            <Text style={type.body}>{readableBase(base)}</Text>
            <Text style={type.small}>{[base.city, base.state, base.pincode].filter(Boolean).join(', ')}{base.source === 'gps' ? ' · from GPS' : ''}</Text>
          </>
        ) : <Text style={type.small}>No base location set yet.</Text>}
        <AppButton small variant="outline" title="Use my current location" loading={busy === 'base'} onPress={updateBase} />
      </Card>

      <Card title="Payout account">
        <KeyValueRow label="Bank" value={p.bankDetails?.bankName || 'Not added'} />
        <KeyValueRow label="Account" value={maskAccount(p.bankDetails?.accountNo)} />
        <KeyValueRow label="IFSC" value={p.bankDetails?.ifsc || 'Not added'} />
        {p.bankDetails?.upiId ? <KeyValueRow label="UPI" value="Linked" /> : null}
        <KeyValueRow label="Payout cycle" value={p.finance?.payoutSchedule === 'weekly' ? 'Weekly, automatic' : p.finance?.payoutSchedule ? 'When you request it' : '—'} />
        {/* QA #45: a new account waits for an admin's check; payouts use the current one until then. */}
        <BankChangeCard profile={p} onSaved={refreshProfile} toast={toast} />
      </Card>

      {p.status === 'approved' ? <NotificationsCard toast={toast} /> : null}
      <AccountPasswordCard user={p.userId && typeof p.userId === 'object' ? p.userId : null} onUpdated={refreshProfile} />
      <HelpCard sos={sos} navigation={navigation} />

      <AppButton title="Sign out" variant="outline" disabled={Boolean(duty.activeOrder)} onPress={() => showAlert('Sign out?', duty.online ? 'You will be set offline first, so no new orders are sent to you.' : 'You can sign in again with your phone number.', [
        { text: 'Cancel', style: 'cancel' },
        // Going offline first stops the server offering orders to a signed-out phone. Best effort: sign-out never depends on it.
        { text: 'Sign out', onPress: async () => { if (duty.online) await duty.setDuty(false); await signOut(); } },
      ])} />
      {duty.activeOrder ? <Text style={type.small}>Finish or cancel your active delivery before signing out.</Text> : null}
      <AppButton title="Delete account" variant="danger" loading={busy === 'delete'} onPress={deleteAccount} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: spacing.sm, alignItems: 'center' },
  flex: { flex: 1 },
  muted: { color: colors.textSecondary },
});
