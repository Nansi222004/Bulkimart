import React, { useCallback, useEffect, useState } from 'react';
import { ToastAndroid } from 'react-native';
import { Text } from './AppText';
import Card from './Card';
import AppInput from './AppInput';
import AppButton from './AppButton';
import { InlineNotice } from './StateViews';
import * as referralApi from '../services/referral.api';
import { getDeviceId } from '../services/push';
import { getInviteCode, INVITE_CODE_HINT } from '../utils/inviteCode';
import { type } from '../theme';

/**
 * Registration: who referred this seller, or a box to add a seller friend's code they skipped at sign-up. The server
 * accepts it only before the application is submitted (POST /api/referrals/apply).
 */
export default function ReferralCodeCard() {
  const [joined, setJoined] = useState(undefined);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try { setJoined(await referralApi.getJoinedReferral()); } catch { setJoined(null); }
  }, []);
  useEffect(() => { load(); }, [load]);
  // Installed from a friend's invite link: offer their code (utils/inviteCode).
  const [inviteCode, setInviteCode] = useState(null);
  useEffect(() => {
    let live = true;
    getInviteCode().then((c) => { if (live && c) { setInviteCode(c); setCode((prev) => prev || c); } });
    return () => { live = false; };
  }, []);

  const apply = async () => {
    setBusy(true); setError('');
    try {
      await referralApi.applyReferralCode(code.trim(), await getDeviceId().catch(() => undefined));
      ToastAndroid.show('Referral code added', ToastAndroid.SHORT);
      await load();
    } catch (e) { setError(e.message || 'Could not add the code.'); }
    finally { setBusy(false); }
  };

  if (joined === undefined) return null;
  if (joined) {
    return <Card title="Referral"><Text style={type.body}>Referred by {joined.referrerName} (code {joined.code}).</Text></Card>;
  }
  return (
    <Card title="Have a referral code?">
      <Text style={type.small}>If a seller friend invited you, add their code before you submit your application.</Text>
      <AppInput label="Referral code" value={code} autoCapitalize="characters" hint={inviteCode && code === inviteCode ? INVITE_CODE_HINT : undefined}
        onChangeText={(v) => { setCode(v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16)); setError(''); }} />
      <AppButton title="Add code" variant="outline" loading={busy} disabled={code.trim().length < 4} onPress={apply} />
      {error ? <InlineNotice tone="error">{error}</InlineNotice> : null}
    </Card>
  );
}
