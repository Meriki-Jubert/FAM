import bcrypt from 'bcryptjs';

const DEFAULT_COST = 12;

export async function hashPassword(plainPassword: string, cost = DEFAULT_COST): Promise<string> {
  return bcrypt.hash(plainPassword, cost);
}

export async function verifyPassword(plainPassword: string, hash: string): Promise<boolean> {
  if (!plainPassword || !hash) return false;
  return bcrypt.compare(plainPassword, hash);
}
