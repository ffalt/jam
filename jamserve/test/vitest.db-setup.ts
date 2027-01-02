import bcrypt from 'bcrypt';
import { vi } from 'vitest';

const FAST_SALT_ROUNDS = 4;

vi.mock('../src/utils/bcrypt.js', async importOriginal => ({
	...(await importOriginal<typeof import('../src/utils/bcrypt.js')>()),
	bcryptPassword: async (password: string) => bcrypt.hash(password, FAST_SALT_ROUNDS)
}));
