import React, { useEffect } from 'react';
import { useDuty } from '../../context/DutyContext';
import ActiveDeliveryView from './ActiveDeliveryView';

/**
 * Current delivery, opened from the Ongoing card on the Duty page (or straight after accepting an offer).
 * When the delivery ends (completed, cancelled or reassigned) the rider is taken back to Duty,
 * where the "How was the customer?" sheet appears.
 */
export default function ActiveDeliveryScreen({ navigation }) {
  const { activeOrder, activeLoaded } = useDuty();
  useEffect(() => {
    if (activeLoaded && !activeOrder) {
      if (navigation.canGoBack()) navigation.goBack();
      else navigation.navigate('Main', { screen: 'Duty' });
    }
  }, [activeOrder, activeLoaded, navigation]);
  return <ActiveDeliveryView navigation={navigation} />;
}
