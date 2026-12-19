import ModalPortal from '../../../components/ModalPortal';
import React, { useCallback, useEffect, useState } from 'react';
import { useAdmin } from '../context/AdminContext';
import { adminGet, adminPost, adminPatch } from '../../../utils/adminApi';

const pinCard = { display: 'grid', gap: 10, padding: 14, borderRadius: 10, border: '1px solid #e2e8f0', backgroundColor: '#f8fafc' };
const pinLabel = { display: 'grid', gap: 4, fontSize: 11, fontWeight: 800, color: '#475569', textTransform: 'uppercase' };
const pinInput = { width: '100%', boxSizing: 'border-box', padding: '8px 10px', borderRadius: 8, border: '1.5px solid #cbd5e1', backgroundColor: '#ffffff', color: '#0f172a', fontSize: 13, fontWeight: 600, fontFamily: 'inherit', textTransform: 'none', outline: 'none' };

export const DeliveryAssignmentTab = () => {
  const { triggerToast } = useAdmin();

  const [unassignedOrders, setUnassignedOrders] = useState([]);
  const [nearbyRiders, setNearbyRiders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedOrder, setSelectedOrder] = useState(null);
  const [pin, setPin] = useState({lat:'',lng:''});
  const [saving, setSaving] = useState(false);
  const eligibleRiders = selectedOrder
    ? nearbyRiders.filter((rider) => (selectedOrder.eligiblePartnerIds || []).includes(String(rider._id)))
    : [];
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await adminGet('/delivery-assignments');
      setUnassignedOrders(data.orders || []);
      setNearbyRiders(data.partners || []);
    } catch (error) { triggerToast(error.message, {type:'error'}); }
    finally { setLoading(false); }
  }, [triggerToast]);
  useEffect(() => { load(); }, [load]);

  const handleAssign = async (rider) => {
    if (saving) return;
    setSaving(true);
    try {
      const { message } = await adminPost(`/delivery-assignments/${selectedOrder._id}`, { partnerId: rider._id });
      triggerToast(message || `Order assigned to ${rider.name}`);
      setSelectedOrder(null);
      await load();
    } catch (error) { triggerToast(error.message, {type:'error'}); }
    finally { setSaving(false); }
  };

  const savePin = async event => {
    event.preventDefault();
    if (saving || !selectedOrder?.pickupStore?._id) return;
    setSaving(true);
    try {
      if (!pin.lat.trim() || !pin.lng.trim()) throw new Error('Enter the store’s actual latitude and longitude.');
      await adminPatch(`/sellers/${selectedOrder.pickupStore._id}/pickup-location`, {lat:Number(pin.lat),lng:Number(pin.lng)});
      triggerToast('Pickup pin saved. Select the order again to revalidate rider eligibility.');
      setSelectedOrder(null); await load();
    } catch(error) {triggerToast(error.message,{type:'error'});}
    finally {setSaving(false);}
  };

  return (
    <div style={{ padding: '20px 24px', display: 'flex', flexDirection: 'column', gap: 20 }}>
      
      {/* Top Header */}
      <div>
        <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800, color: '#0f172a' }}>Manual Delivery Assignment Queue</h2>
        <p style={{ margin: '4px 0 0 0', fontSize: 12, color: '#64748b' }}>Manual order dispatch and nearest available delivery partner allocation panel.</p>
      </div>

      {/* Unassigned Table */}
      <div tabIndex={0} role="region" aria-label="Scrollable data table" style={{ backgroundColor: '#ffffff', borderRadius: 12, border: '1px solid #e2e8f0', overflow: 'hidden' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 12.5 }}>
          <thead>
            <tr style={{ backgroundColor: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#475569', fontWeight: 800 }}>
              <th style={{ padding: '12px 16px' }}>Order Ref</th>
              <th style={{ padding: '12px 16px' }}>Status</th>
              <th style={{ padding: '12px 16px' }}>Delivery Address</th>
              <th style={{ padding: '12px 16px' }}>Order Category</th>
              <th style={{ padding: '12px 16px' }}>Pickup Store</th>
              <th style={{ padding: '12px 16px' }}>Priority Level</th>
              <th style={{ padding: '12px 16px', textAlign: 'right' }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={7} style={{ textAlign: 'center', padding: 35 }}>Loading assignment queue…</td></tr>
            ) : unassignedOrders.length === 0 ? (
              <tr>
                <td colSpan={7} style={{ textAlign: 'center', padding: '35px 0', color: '#10b981', fontWeight: 800 }}>
                  ✓ All orders currently assigned to delivery partners!
                </td>
              </tr>
            ) : (
              unassignedOrders.map(ord => (
                <tr key={ord._id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                  <td style={{ padding: '12px 16px', fontFamily: 'monospace', fontWeight: 800 }}>{ord.orderNo}</td>
                  <td style={{ padding: '12px 16px', fontWeight: 800, color: '#0f172a' }}>Ready for pickup</td>
                  <td style={{ padding: '12px 16px', color: '#475569' }}>{ord.city} · {ord.pincode}</td>
                  <td style={{ padding: '12px 16px', color: '#6366f1', fontWeight: 700 }}>{ord.channel === 'grocery' ? 'Quick Commerce' : 'E-Commerce'}</td>
                  <td style={{ padding: '12px 16px', fontWeight: 700 }}>{ord.pickupError || ord.pickupStore?.name || 'Validated on assignment'}</td>
                  <td style={{ padding: '12px 16px' }}>
                    <span style={{
                      padding: '3px 10px',
                      borderRadius: 12,
                      fontSize: 10,
                      fontWeight: 800,
                      backgroundColor: ord.needsManualAssignment ? '#fffbe6' : '#ebfdf2',
                      color: ord.needsManualAssignment ? '#d48806' : '#047857'
                    }}>
                      {ord.needsManualAssignment ? 'Needs attention' : 'Normal'}
                    </span>
                  </td>
                  <td style={{ padding: '12px 16px', textAlign: 'right' }}>
                    <button
                      onClick={() => {setSelectedOrder(ord);setPin({lat:String(ord.pickupStore?.lat ?? ''),lng:String(ord.pickupStore?.lng ?? '')});}}
                      style={{ padding: '6px 12px', borderRadius: 6, backgroundColor: '#10b981', color: '#ffffff', border: 'none', fontSize: 11, fontWeight: 800, cursor: 'pointer' }}
                    >
                      {ord.deliveryPartnerId ? 'Reassign Partner' : '+ Assign Partner'}
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* MANUAL ASSIGNMENT MODAL */}
      {selectedOrder && (
        <ModalPortal className="admin-modal-overlay">
          <div className="admin-modal-sheet" style={{ maxWidth: 580 }}>
            
            <div className="admin-modal-header">
              <div>
                <h3 className="admin-modal-title">Assign Partner for Order {selectedOrder.orderNo}</h3>
                <span style={{ fontSize: 11, color: '#64748b', fontWeight: 700 }}>{selectedOrder.city} • {selectedOrder.pincode}</span>
              </div>
              <button className="admin-modal-close" onClick={() => setSelectedOrder(null)}>✕</button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '12px 0' }}>
              {selectedOrder.pickupError && <p role="alert" style={{ margin: 0, padding: '10px 12px', borderRadius: 8, backgroundColor: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c', fontSize: 12, fontWeight: 700 }}>{selectedOrder.pickupError}</p>}
              {selectedOrder.pickupStore?._id && <form onSubmit={savePin} style={pinCard}>
                <div>
                  <div style={{ fontSize: 13, fontWeight: 800, color: '#0f172a' }}>Store pickup pin · {selectedOrder.pickupStore.name || 'Store'}</div>
                  <div style={{ fontSize: 11.5, color: '#64748b', marginTop: 2 }}>Correct these only if the store's map point is wrong. The store's address stays the same.</div>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <label style={pinLabel}>Latitude
                    <input style={pinInput} aria-label="Store pickup latitude" type="number" min="-90" max="90" step="any" required value={pin.lat} onChange={event=>setPin({...pin,lat:event.target.value})}/>
                  </label>
                  <label style={pinLabel}>Longitude
                    <input style={pinInput} aria-label="Store pickup longitude" type="number" min="-180" max="180" step="any" required value={pin.lng} onChange={event=>setPin({...pin,lng:event.target.value})}/>
                  </label>
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                  <button type="submit" disabled={saving} style={{ padding: '7px 14px', borderRadius: 8, border: '1.5px solid #0ea5e9', backgroundColor: '#ffffff', color: '#0369a1', fontSize: 12, fontWeight: 800, cursor: saving ? 'not-allowed' : 'pointer', opacity: saving ? 0.6 : 1 }}>
                    {saving ? 'Saving…' : 'Save pickup pin'}
                  </button>
                </div>
              </form>}
              <span style={{ fontSize: 11, fontWeight: 800, color: '#475569', textTransform: 'uppercase' }}>Eligible Nearby Riders ({eligibleRiders.length})</span>

              {eligibleRiders.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '20px 0', color: '#94a3b8', fontSize: 12 }}>No nearby riders available.</div>
              ) : eligibleRiders.map(rider => (
                <div key={rider._id} style={{ padding: 12, borderRadius: 10, backgroundColor: '#f8fafc', border: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <div style={{ fontWeight: 800, color: '#0f172a', fontSize: 13 }}>{rider.name}</div>
                    <span style={{ fontSize: 11, color: '#64748b' }}>{rider.phone || 'No phone'} • zones: {(rider.zones || []).join(', ') || 'unrestricted'}</span>
                    {rider.complianceWarning && <span style={{ fontSize: 11, color: '#b45309' }} title="Document checks are in warning mode: this does not block assignment yet.">⚠ {rider.complianceWarning}</span>}
                  </div>

                  <button
                    onClick={() => handleAssign(rider)}
                    style={{
                      padding: '6px 12px',
                      borderRadius: 6,
                      border: 'none',
                      backgroundColor: rider.status === 'Available' ? '#10b981' : '#cbd5e1',
                      color: '#ffffff',
                      fontWeight: 800,
                      fontSize: 11,
                      cursor: rider.status === 'Available' ? 'pointer' : 'not-allowed'
                    }}
                    disabled={saving || !!selectedOrder.pickupError || rider.status !== 'Available'}
                  >
                    {rider.status === 'Available' ? 'Assign Rider' : 'Rider Busy'}
                  </button>
                </div>
              ))}
            </div>

          </div>
        </ModalPortal>
      )}

    </div>
  );
};

export default DeliveryAssignmentTab;
