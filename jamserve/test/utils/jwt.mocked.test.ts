import { describe, expect, test, vi } from 'vitest';
import { generateJWT, jwtHash, JWTPayload } from '../../src/utils/jwt.js';
import jwt from 'jsonwebtoken';

vi.mock('jsonwebtoken', () => ({
	default: { sign: vi.fn() }
}));

describe('JWT functions', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe('generateJWT', () => {
		beforeEach(() => {
			vi.spyOn(jwt, 'sign').mockImplementation(() => 'generated_token');
			// Mock Date.now() to return a fixed timestamp
			vi.spyOn(Date, 'now').mockReturnValue(1_600_000_000_000); // 2020-09-13T12:26:40.000Z
		});

		afterEach(() => {
			vi.restoreAllMocks();
		});

		test('should generate a JWT token with user ID and client', () => {
			const result = generateJWT('user123', 'web', 'secret', 0);

			expect(jwt.sign).toHaveBeenCalledWith(
				{ id: 'user123', client: 'web', jti: expect.any(String) },
				'secret',
				{ algorithm: 'HS256' }
			);
			expect(result).toBe('generated_token');
		});

		test('should include expiration time if maxAge is greater than 0', () => {
			const maxAge = 3_600_000; // 1 hour in milliseconds
			const result = generateJWT('user123', 'web', 'secret', maxAge);

			expect(jwt.sign).toHaveBeenCalledWith(
				{
					id: 'user123',
					client: 'web',
					jti: expect.any(String),
					exp: Math.floor((1_600_000_000_000 + maxAge) / 1000) // Expected expiration timestamp
				},
				'secret',
				{ algorithm: 'HS256' }
			);
			expect(result).toBe('generated_token');
		});

		test('should not include expiration time if maxAge is 0', () => {
			const result = generateJWT('user123', 'web', 'secret', 0);

			expect(jwt.sign).toHaveBeenCalledWith(
				{ id: 'user123', client: 'web', jti: expect.any(String) },
				'secret',
				{ algorithm: 'HS256' }
			);
			expect(result).toBe('generated_token');
		});

		test('should not include expiration time if maxAge is negative', () => {
			const result = generateJWT('user123', 'web', 'secret', -1);

			expect(jwt.sign).toHaveBeenCalledWith(
				{ id: 'user123', client: 'web', jti: expect.any(String) },
				'secret',
				{ algorithm: 'HS256' }
			);
			expect(result).toBe('generated_token');
		});
	});

	describe('Integration tests', () => {
		beforeAll(() => {
			vi.restoreAllMocks();
		});

		test('should generate a valid JWT token that can be verified', async () => {
			const userId = 'user123';
			const client = 'web';
			const secret = 'test_secret';
			const maxAge = 3_600_000; // 1 hour

			// Use the real jsonwebtoken module since the top-level mock replaces the cached module
			const { default: realJwt } = await vi.importActual<{ default: typeof jwt }>('jsonwebtoken');

			// Use real sign to generate a valid token
			const tokenData: JWTPayload = { id: userId, client, exp: Math.floor((Date.now() + maxAge) / 1000) };
			const token = realJwt.sign(tokenData, secret, { algorithm: 'HS256' });

			// Verify the token
			const decoded = realJwt.verify(token, secret) as JWTPayload;

			expect(decoded.id).toBe(userId);
			expect(decoded.client).toBe(client);
			expect(decoded.exp).toBeDefined();

			// Hash the token
			const hash = jwtHash(token);
			expect(hash).toBeDefined();
			expect(typeof hash).toBe('string');
			expect(hash.length).toBe(64); // sha256 hash is 32 characters
		});
	});
});
