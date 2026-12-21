// @generated
// This file was automatically generated and should not be edited.

import { HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { JamConfiguration } from './jam.configuration';
import { type HTTPOptions, JamHttpService } from './jam.http.service';
import type { Jam } from './model/jam-rest-data';

export interface Auth {
	server: string;
	username: string;
	session: boolean;
	token?: string;
	refreshToken?: string;
	version?: string;
}

export function isUnauthorized(error: unknown): boolean {
	return error instanceof HttpErrorResponse && error.status === 401;
}

@Injectable()
export class JamAuthService {
	static readonly version = '0.2.1';
	static readonly apiPrefix = '/jam/v1';
	user?: Jam.SessionUser = undefined;
	auth?: Auth = undefined;
	checked: boolean = false;
	loaded: boolean = false;
	private refreshing?: Promise<boolean>;
	private readonly http = inject(JamHttpService);
	private readonly configuration = inject(JamConfiguration);

	async load(): Promise<void> {
		const o = await this.configuration.fromStorage();
		this.user = o ? o.user : undefined;
		this.auth = o ? o.auth : undefined;
		if (this.user) {
			await this.configuration.userChangeNotify(this.user);
		}
		this.loaded = true;
	}

	async check(): Promise<void> {
		this.checked = true;
		if (!this.auth?.server) {
			return;
		}
		try {
			let data = await this.http.get<Jam.Session>(`${this.auth.server}${JamAuthService.apiPrefix}/session`, this.getHTTPOptions());
			if (!data.user && this.auth.token && await this.refresh()) {
				data = await this.http.get<Jam.Session>(`${this.auth.server}${JamAuthService.apiPrefix}/session`, this.getHTTPOptions());
			}
			if (data.user) {
				this.user = data.user;
				this.auth.version = data.version;
				await this.configuration.toStorage({ auth: this.auth, user: this.user });
			} else {
				this.user = undefined;
			}
		} catch (error: unknown) {
			return Promise.reject(error ?? new Error('Server error'));
		}
	}

	async canUseSession(server: string): Promise<boolean> {
		if (this.configuration.forceSessionUsage) {
			return true;
		}
		const data = await this.http.get<Jam.Session>(`${server}${JamAuthService.apiPrefix}/session`, { withCredentials: false });
		return (data.allowedCookieDomains ?? []).includes(this.configuration.domain());
	}

	async login(server: string, username: string, password: string): Promise<void> {
		const canUseSession = await this.canUseSession(server);
		try {
			const data = await this.http.post<Jam.Session>(`${server}${JamAuthService.apiPrefix}/auth/login`, {
				client: this.configuration.clientName,
				username,
				password,
				jwt: !canUseSession
			}, { withCredentials: canUseSession });
			if (!data.user) {
				throw new Error('Invalid login response');
			}
			this.user = data.user;
			this.auth = {
				server,
				username: data.user.name,
				session: canUseSession,
				token: canUseSession ? undefined : data.jwt,
				refreshToken: canUseSession ? undefined : data.refreshToken,
				version: data.version
			};
			await this.configuration.toStorage({ auth: this.auth, user: this.user });
			await this.configuration.userChangeNotify(this.user);
		} catch (error: unknown) {
			await this.clear();
			if (typeof error === 'string') {
				return Promise.reject(new Error(error));
			}
			if (
				error !== null &&
				typeof error === 'object' &&
				('error' in error) &&
				error.error !== null &&
				typeof error.error === 'object' &&
				('error' in error.error) &&
				typeof error.error.error === 'string'
			) {
				return Promise.reject(new Error(error.error.error));
			}
			if (error instanceof HttpErrorResponse) {
				return Promise.reject(new Error(error.message || `HTTP error ${error.status}`));
			}
			return Promise.reject(new Error(error instanceof Error && error.message ? error.message : 'Server Error'));
		}
	}

	async refresh(): Promise<boolean> {
		this.refreshing ??= this.refreshTokens().finally(() => {
			this.refreshing = undefined;
		});
		return this.refreshing;
	}

	async handleUnauthorized(): Promise<boolean> {
		if (!this.auth) {
			return false;
		}
		if (this.auth.token) {
			if (await this.refresh()) {
				return true;
			}
			await this.clear();
			return false;
		}
		try {
			await this.check();
		} catch {
			return false;
		}
		if (!this.user) {
			await this.clear();
		}
		return false;
	}

	getHTTPHeaders(): HttpHeaders | undefined {
		if (this.auth?.token) {
			return new HttpHeaders({ Authorization: `Bearer ${this.auth.token}` });
		}
		return;
	}

	getHTTPOptions(): HTTPOptions {
		return this.auth?.token ? { withCredentials: false, headers: this.getHTTPHeaders() } : { withCredentials: true };
	}

	async logout(): Promise<void> {
		if (this.auth) {
			const url = `${this.auth.server}${JamAuthService.apiPrefix}/auth/logout`;
			const options = this.getHTTPOptions();
			await this.clear();
			await this.http.post(url, {}, options);
		} else {
			await this.clear();
		}
	}

	async clear(): Promise<void> {
		await this.configuration.toStorage(undefined);
		await this.configuration.userChangeNotify(undefined);
		this.user = undefined;
		this.auth = undefined;
	}

	isLoggedIn(): boolean {
		return !!(this.user && this.auth);
	}

	private async adoptStoredTokens(): Promise<boolean> {
		const stored = await this.configuration.fromStorage();
		if (!this.auth || !stored?.auth.token || stored.auth.server !== this.auth.server || stored.user.id !== this.user?.id || stored.auth.refreshToken === this.auth.refreshToken) {
			return false;
		}
		this.auth = stored.auth;
		this.user = stored.user;
		return true;
	}

	private async refreshTokens(): Promise<boolean> {
		if (await this.adoptStoredTokens()) {
			return true;
		}
		const auth = this.auth;
		if (!auth?.refreshToken) {
			return false;
		}
		try {
			const data = await this.http.post<Jam.Session>(`${auth.server}${JamAuthService.apiPrefix}/auth/refresh`, { refreshToken: auth.refreshToken }, { withCredentials: false });
			if (!data.user || !data.jwt || !data.refreshToken) {
				return false;
			}
			this.user = data.user;
			this.auth = { ...auth, token: data.jwt, refreshToken: data.refreshToken, version: data.version };
			await this.configuration.toStorage({ auth: this.auth, user: this.user });
			return true;
		} catch (error: unknown) {
			if (await this.adoptStoredTokens()) {
				return true;
			}
			if (isUnauthorized(error)) {
				return false;
			}
			throw error;
		}
	}
}
