import { useEffect, useState } from 'react';
import { collection, doc, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase';
import { useApp } from '../context/AppContext';
import { useQuery } from './hooks';
import { leaveQuery } from './data';
import { canAct, dueTone } from './flow';
import { usePayments } from '../pages/Payments';
import { myTodo, useAssignments } from '../pages/Assign';
import { useAllAttFixes } from '../pages/AttFix';

export function useFleetConfig() {
  const [fleet, setFleet] = useState({ approverEmails: [] });
  useEffect(() => onSnapshot(doc(db, 'hrSettings', 'fleet'), (s) => setFleet({ approverEmails: [], ...(s.exists() ? s.data() : {}) }), () => {}), []);
  return fleet;
}
export const useLeaves = () => { const { email, can } = useApp(); const all = can('viewAllLeave'); return useQuery(() => leaveQuery(email, can), [email, all]); };
export const useBookings = () => useQuery(() => collection(db, 'vehicleBookings'), []);
export const useVehicles = () => useQuery(() => collection(db, 'hrVehicles'), []);

// Số việc chờ tôi xử lý — hiện huy hiệu trên menu
export function usePending() {
  const { email, roles, canFleet } = useApp();
  const { data: leaves } = useLeaves();
  const { data: bookings } = useBookings();
  const { data: vehicles } = useVehicles();
  const { data: payments } = usePayments();
  const { data: assigns } = useAssignments();
  const at = myTodo(assigns, email);
  const { data: fixes } = useAllAttFixes();
  const { can } = useApp();
  return {
    assign: at.doIt.length + at.review.length,
    attfix: fixes.filter((d) => canAct(d, email, roles)).length,
    assignReview: at.review.length,
    payment: payments.filter((d) => canAct(d, email, roles)).length + (can('payPayments') ? payments.filter((d) => d.status === 'Đã duyệt').length : 0),
    paymentApprove: payments.filter((d) => canAct(d, email, roles)).length,
    leave: leaves.filter((d) => canAct(d, email, roles)).length,
    booking: bookings.filter((d) => canAct(d, email, roles)).length,
    vehicleDue: canFleet ? vehicles.filter((v) => v.status !== 'Ngưng sử dụng' && [v.nextInspection, v.insuranceExpiry, v.nextMaintenance].some((x) => dueTone(x).tone === 'red' || dueTone(x).tone === 'amber')).length : 0,
  };
}
