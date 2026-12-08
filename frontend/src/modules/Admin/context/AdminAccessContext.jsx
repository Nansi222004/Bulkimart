import { createContext, useContext } from 'react';
import { DEFAULT_ACCESS } from '../utils/adminAccess';

/** RBAC Phase 1: the signed-in admin's access, from GET /api/auth/me (provided by AdminSessionGate). */
export const AdminAccessContext = createContext(DEFAULT_ACCESS);
export const useAdminAccess = () => useContext(AdminAccessContext) || DEFAULT_ACCESS;
