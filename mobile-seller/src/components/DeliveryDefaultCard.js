import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Text } from './AppText';
import Card from './Card';
import KeyValueRow from './KeyValueRow';
import { InlineNotice } from './StateViews';
import { useAuth } from '../context/AuthContext';
import { DELIVERY_HINTS } from '../utils/deliveryMethod';
import { spacing, type } from '../theme';

const STATUS_TEXT = { pending_approval: 'Pending approval', setup_pending: 'Setup pending', area_required: 'Delivery area needed', active: 'Active' };

/**
 * The registered default delivery method — read-only (GET /api/sellers/me → deliveryDefault). Chosen once at
 * registration; there is no way to change it in the app. `compact` (Products) shows only a short line unless
 * something is pending (FBB approval, Self Delivery area), in which case the next steps are listed.
 */
export default function DeliveryDefaultCard({ compact = false }) {
  const { deliveryDefault: view } = useAuth();
  if (!view) return null;
  const pending = view.status !== 'active';
  if (compact && !pending) return <Text style={type.small}>New products use your default delivery method: {view.label}.</Text>;
  return (
    <Card title="Default delivery method">
      <KeyValueRow label="Method" value={view.label} />
      <KeyValueRow label="Status" value={STATUS_TEXT[view.status] || view.status} />
      {!compact ? <Text style={type.small}>{DELIVERY_HINTS[view.method]}</Text> : null}
      {view.nextSteps?.length ? (
        <InlineNotice tone={pending ? 'warning' : 'info'}>{view.nextSteps.map((step, i) => `${i + 1}. ${step}`).join('\n')}</InlineNotice>
      ) : null}
      <View style={styles.gap}>
        <Text style={type.small}>{view.registered ? 'Chosen at registration.' : 'Your store had no registered default, so new products use Easy Ship.'} New products use it automatically and it cannot be changed here. To change individual products, use "Change delivery method" in Products.</Text>
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({ gap: { marginTop: spacing.xs } });
