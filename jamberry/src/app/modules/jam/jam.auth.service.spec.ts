import { HttpErrorResponse, HttpEventType } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type Auth, JamAuthService } from './jam.auth.service';
import { JamBaseService } from './jam.base.service';
import { JamConfiguration } from './jam.configuration';
import { JamHttpService } from './jam.http.service';
import type { Jam } from './model/jam-rest-data';

type Stored = { user: Jam.SessionUser; auth: Auth } | undefined;

const server = 'http://server';
const user: Jam.SessionUser = { id: 'u1', name: 'user', roles: { admin: false, podcast: false, stream: true, upload: false } };
const unauthorized = new HttpErrorResponse({ status: 401 });

class FakeConfiguration extends JamConfiguration {
	clientName = 'test';
	forceSessionUsage = false;
	stored: Stored;
	notify = vi.fn<(user: Jam.SessionUser | undefined) => Promise<void>>(async () => undefined);

	domain(): string {
		return 'http://client';
	}

	async userChangeNotify(value: Jam.SessionUser | undefined): Promise<void> {
		await this.notify(value);
	}

	async fromStorage(): Promise<Stored> {
		return this.stored ? structuredClone(this.stored) : undefined;
	}

	async toStorage(data: Stored): Promise<void> {
		this.stored = data ? structuredClone(data) : undefined;
	}
}

function bearer(options: { headers?: { get: (name: string) => string | null } }): string | null | undefined {
	return options.headers?.get('Authorization');
}

describe('JamAuthService token refresh', () => {
	let http: { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn>; raw: ReturnType<typeof vi.fn> };
	let configuration: FakeConfiguration;
	let auth: JamAuthService;
	let base: JamBaseService;

	function loginWithToken(): void {
		auth.user = user;
		auth.auth = { server, username: user.name, session: false, token: 'old-jwt', refreshToken: 'refresh-1' };
		configuration.stored = { user, auth: { ...auth.auth } };
	}

	function refreshResponds(): void {
		http.post.mockImplementation(async (url: string) => {
			if (url.endsWith('/auth/refresh')) {
				return { version: '1', user, jwt: 'new-jwt', refreshToken: 'refresh-2' };
			}
			throw new Error(`unexpected ${url}`);
		});
	}

	beforeEach(() => {
		http = { get: vi.fn(), post: vi.fn(), raw: vi.fn() };
		configuration = new FakeConfiguration();
		TestBed.configureTestingModule({
			providers: [
				JamAuthService,
				JamBaseService,
				{ provide: JamHttpService, useValue: http },
				{ provide: JamConfiguration, useValue: configuration }
			],
			teardown: { destroyAfterEach: false }
		});
		auth = TestBed.inject(JamAuthService);
		base = TestBed.inject(JamBaseService);
	});

	it('should refresh the token on 401 and retry the request with the new token', async () => {
		loginWithToken();
		refreshResponds();
		http.get.mockImplementation(async (_url: string, options: { headers?: { get: (name: string) => string | null } }) => {
			if (bearer(options) === 'Bearer old-jwt') {
				throw unauthorized;
			}
			return 'data';
		});

		await expect(base.requestData('/track/id', {})).resolves.toBe('data');

		expect(auth.auth?.token).toBe('new-jwt');
		expect(auth.auth?.refreshToken).toBe('refresh-2');
		expect(configuration.stored?.auth.refreshToken).toBe('refresh-2');
		expect(http.post).toHaveBeenCalledWith(`${server}/jam/v1/auth/refresh`, { refreshToken: 'refresh-1' }, { withCredentials: false });
	});

	it('should refresh only once for parallel 401 responses', async () => {
		loginWithToken();
		refreshResponds();
		http.get.mockImplementation(async (_url: string, options: { headers?: { get: (name: string) => string | null } }) => {
			if (bearer(options) === 'Bearer old-jwt') {
				throw unauthorized;
			}
			return 'data';
		});

		await Promise.all([base.requestData('/a', {}), base.requestData('/b', {}), base.requestData('/c', {})]);

		expect(http.post).toHaveBeenCalledTimes(1);
	});

	it('should log out when the refresh token is rejected', async () => {
		loginWithToken();
		http.post.mockRejectedValue(unauthorized);
		http.get.mockRejectedValue(unauthorized);

		await expect(base.requestData('/track/id', {})).rejects.toBe(unauthorized);

		expect(auth.isLoggedIn()).toBe(false);
		expect(configuration.stored).toBeUndefined();
		expect(configuration.notify).toHaveBeenCalledWith(undefined);
	});

	it('should stay logged in when the refresh fails because of the network', async () => {
		loginWithToken();
		const offline = new Error('Could not reach server');
		http.post.mockRejectedValue(offline);
		http.get.mockRejectedValue(unauthorized);

		await expect(base.requestData('/track/id', {})).rejects.toBe(offline);

		expect(auth.isLoggedIn()).toBe(true);
	});

	it('should use the tokens another tab has already refreshed', async () => {
		loginWithToken();
		configuration.stored = { user, auth: { server, username: user.name, session: false, token: 'tab-jwt', refreshToken: 'tab-refresh' } };
		http.get.mockImplementation(async (_url: string, options: { headers?: { get: (name: string) => string | null } }) => {
			if (bearer(options) === 'Bearer old-jwt') {
				throw unauthorized;
			}
			return 'data';
		});

		await expect(base.requestData('/track/id', {})).resolves.toBe('data');

		expect(http.post).not.toHaveBeenCalled();
		expect(auth.auth?.token).toBe('tab-jwt');
	});

	it('should refresh an expired token when checking the session', async () => {
		loginWithToken();
		refreshResponds();
		http.get.mockImplementation(async (_url: string, options: { headers?: { get: (name: string) => string | null } }) => bearer(options) === 'Bearer new-jwt' ? { version: '1', user } : { version: '1' });

		await auth.check();

		expect(auth.isLoggedIn()).toBe(true);
		expect(auth.auth?.token).toBe('new-jwt');
	});

	it('should keep a valid cookie session on a 401 for a missing role', async () => {
		auth.user = user;
		auth.auth = { server, username: user.name, session: true };
		configuration.stored = { user, auth: { ...auth.auth } };
		http.get.mockImplementation(async (url: string) => {
			if (url.endsWith('/session')) {
				return { version: '1', user };
			}
			throw unauthorized;
		});

		await expect(base.requestData('/admin/settings/get', {})).rejects.toBe(unauthorized);

		expect(auth.isLoggedIn()).toBe(true);
		expect(http.post).not.toHaveBeenCalled();
	});

	it('should log out when the cookie session has expired', async () => {
		auth.user = user;
		auth.auth = { server, username: user.name, session: true };
		configuration.stored = { user, auth: { ...auth.auth } };
		http.get.mockImplementation(async (url: string) => {
			if (url.endsWith('/session')) {
				return { version: '1' };
			}
			throw unauthorized;
		});

		await expect(base.requestData('/track/id', {})).rejects.toBe(unauthorized);

		expect(auth.isLoggedIn()).toBe(false);
		expect(configuration.notify).toHaveBeenCalledWith(undefined);
	});

	it('should not use the tokens of another user stored by another tab', async () => {
		loginWithToken();
		refreshResponds();
		const other: Jam.SessionUser = { ...user, id: 'u2', name: 'other' };
		configuration.stored = { user: other, auth: { server, username: other.name, session: false, token: 'other-jwt', refreshToken: 'other-refresh' } };

		await expect(auth.refresh()).resolves.toBe(true);

		expect(http.post).toHaveBeenCalledWith(`${server}/jam/v1/auth/refresh`, { refreshToken: 'refresh-1' }, { withCredentials: false });
		expect(auth.user?.id).toBe('u1');
		expect(auth.auth?.token).toBe('new-jwt');
	});

	it('should refresh the token on 401 and retry an upload', async () => {
		loginWithToken();
		refreshResponds();
		const postObserve = vi.fn((_url: string, _body: unknown, options: { headers?: { get: (name: string) => string | null } }) =>
			bearer(options) === 'Bearer old-jwt' ? throwError(() => unauthorized) : of({ type: HttpEventType.Sent }));
		(http as unknown as { postObserve: typeof postObserve }).postObserve = postObserve;

		const event = await firstValueFrom(base.upload('/track/upload', {}, 'file', new File([], 'a.mp3')));

		expect(event.type).toBe(HttpEventType.Sent);
		expect(postObserve).toHaveBeenCalledTimes(2);
		expect(auth.auth?.token).toBe('new-jwt');
	});
});
