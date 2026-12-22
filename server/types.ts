export type UserRole = 'admin' | 'parent' | 'student';

export interface PublicUser {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  isActive: boolean;
  mustChangePassword: boolean;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
}

export interface SessionInfo {
  id: string;
  userId: string;
  expiresAt: string;
}

export interface AuthContext {
  user: PublicUser;
  session: SessionInfo;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}
