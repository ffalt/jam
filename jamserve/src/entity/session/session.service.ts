import { OrmService } from '../../modules/engine/services/orm.service.js';
import { ConfigService } from '../../modules/engine/services/config.service.js';
import { Session } from './session.js';
import { SessionMode } from '../../types/enums.js';
import { injectable, inject } from 'inversify';
import { Op } from 'sequelize';
import { SessionData } from '../../types/express.js';
import { randomString } from '../../utils/random.js';
import { generateJWT, generateRefreshToken, jwtHash } from '../../utils/jwt.js';
import { User } from '../user/user.js';

export interface RefreshResult {
	user: User;
	jwt: string;
	refreshToken: string;
}

export interface SessionNotifyEventObject {
	clearCache(): Promise<void>;
	evict(sessionID: string): void;
}

@injectable()
export class SessionService {
	@inject(OrmService)
	private readonly ormService!: OrmService;

	@inject(ConfigService)
	private readonly configService!: ConfigService;

	private static readonly JWTH_CACHE_MAX = 10_000;
	private static readonly TOUCH_INTERVAL_MAX_MS = 60 * 60 * 1000;
	private static readonly REFRESH_REUSE_GRACE_MS = 60 * 1000;
	private readonly events: Array<SessionNotifyEventObject> = [];
	private readonly jwthCache = new Set<string>();

	expired(data: Session): boolean {
		return data.expires ? (data.expires < new Date()) : false;
	}

	expiredData(data: SessionData): boolean {
		const now = Date.now();
		// eslint-disable-next-line @typescript-eslint/no-deprecated
		const expires = data.cookie.expires;
		if (expires && new Date(expires).valueOf() < now) {
			return true;
		}
		const absolute = this.absoluteExpires(data.created);
		return absolute !== undefined && absolute < now;
	}

	private absoluteExpires(created?: number): number | undefined {
		const { absoluteMaxAge } = this.configService.env.session;
		return absoluteMaxAge > 0 ? (created ?? Date.now()) + absoluteMaxAge : undefined;
	}

	private capExpires(session: Session, expires?: Date): Date | undefined {
		const absolute = this.absoluteExpires(session.createdAt.valueOf());
		if (absolute === undefined) {
			return expires;
		}
		return (!expires || expires.valueOf() > absolute) ? new Date(absolute) : expires;
	}

	async exists(sessionID: string): Promise<boolean> {
		return !!(await this.getSession(sessionID));
	}

	async set(sid: string, data: SessionData): Promise<void> {
		const orm = this.ormService.fork();
		let session = await this.getSession(sid);
		if (!data.passport.user) {
			if (session) {
				await orm.Session.removeAndFlush(session);
			}
			return;
		}
		const isNewSession = !session;
		session ??= orm.Session.create({ sessionID: sid });
		session.expires = this.capExpires(session, this.nextExpires(session, data));
		session.jwth = data.jwth;
		session.refreshHash = data.refreshHash;
		session.agent = data.userAgent || '';
		session.client = data.client || '';
		session.cookie = JSON.stringify(data.cookie);
		session.mode = data.jwth ? SessionMode.jwt : SessionMode.browser;
		if (session.user.id() !== data.passport.user) {
			await session.user.set(await orm.User.oneOrFailByID(data.passport.user));
		}
		await orm.Session.persistAndFlush(session);
		if (isNewSession) {
			await this.clearExpiredByUserID(data.passport.user);
		}
	}

	private nextExpires(session: Session, data: SessionData): Date | undefined {
		if (!data.jwth) {
			// eslint-disable-next-line @typescript-eslint/no-deprecated
			return data.cookie.expires ?? undefined;
		}
		if (session.jwth === data.jwth) {
			return session.expires;
		}
		return this.refreshExpires();
	}

	private refreshExpires(): Date | undefined {
		const { refreshMaxAge } = this.configService.env.jwt;
		return refreshMaxAge > 0 ? new Date(Date.now() + refreshMaxAge) : undefined;
	}

	async touch(sid: string, data: SessionData): Promise<void> {
		// eslint-disable-next-line @typescript-eslint/no-deprecated
		const expires = data.cookie.expires;
		if (!expires || data.jwth) {
			return;
		}
		const session = await this.getSession(sid);
		if (!session) {
			return;
		}
		const next = this.capExpires(session, new Date(expires));
		const interval = Math.min(SessionService.TOUCH_INTERVAL_MAX_MS, (data.cookie.originalMaxAge ?? 0) / 10);
		if (!next || (session.expires && (next.valueOf() - session.expires.valueOf()) < interval)) {
			return;
		}
		session.expires = next;
		session.cookie = JSON.stringify(data.cookie);
		const orm = this.ormService.fork();
		await orm.Session.persistAndFlush(session);
	}

	async refresh(refreshToken: string): Promise<RefreshResult | undefined> {
		const orm = this.ormService.fork();
		const hash = jwtHash(refreshToken);
		const session = await orm.Session.findOne({ where: { refreshHash: hash } });
		if (!session) {
			await this.handleRefreshReuse(hash);
			return;
		}
		if (this.expired(session)) {
			await this.remove(session.sessionID);
			return;
		}
		const user = await orm.User.findOneByID(session.user.idOrFail());
		if (!user) {
			await this.remove(session.sessionID);
			return;
		}
		const { secret, maxAge } = this.configService.env.jwt;
		const jwt = generateJWT(user.id, session.client, secret, maxAge);
		const nextRefreshToken = generateRefreshToken();
		const rotated = await orm.Session.updateByQuery({
			jwth: jwtHash(jwt),
			refreshHash: jwtHash(nextRefreshToken),
			refreshHashPrevious: hash,
			refreshRotatedAt: new Date(),
			expires: this.capExpires(session, this.refreshExpires())
		}, { where: { id: session.id, refreshHash: hash } });
		if (rotated === 0) {
			return;
		}
		if (session.jwth) {
			this.jwthCache.delete(session.jwth);
		}
		this.evict(session.sessionID);
		return { user, jwt, refreshToken: nextRefreshToken };
	}

	private async handleRefreshReuse(hash: string): Promise<void> {
		const orm = this.ormService.fork();
		const session = await orm.Session.findOne({ where: { refreshHashPrevious: hash } });
		if (!session) {
			return;
		}
		const sinceRotation = Date.now() - (session.refreshRotatedAt ?? session.updatedAt).valueOf();
		if (sinceRotation > SessionService.REFRESH_REUSE_GRACE_MS) {
			await this.remove(session.sessionID);
		}
	}

	private evict(sessionID: string): void {
		for (const notify of this.events) {
			notify.evict(sessionID);
		}
	}

	async all(): Promise<Array<SessionData>> {
		const orm = this.ormService.fork();
		const sessions = await orm.Session.all();
		return sessions.map(session => SessionService.toExpress(session));
	}

	async getSession(sessionID: string): Promise<Session | undefined> {
		const session = await this.findSession(sessionID);
		if (session && this.expired(session)) {
			await this.remove(sessionID);
			return;
		}
		return session;
	}

	private async findSession(sessionID: string): Promise<Session | undefined> {
		const orm = this.ormService.fork();
		return (await orm.Session.findOne({ where: { sessionID } })) ?? undefined;
	}

	async clearExpired(): Promise<void> {
		const orm = this.ormService.fork();
		const removed = await orm.Session.removeByQueryAndFlush({ where: { expires: { [Op.lt]: new Date() } } });
		await this.clearCacheIfRemoved(removed);
	}

	async clearExpiredByUserID(userID: string): Promise<void> {
		const orm = this.ormService.fork();
		const removed = await orm.Session.removeByQueryAndFlush({ where: { user: userID, expires: { [Op.lt]: new Date() } } });
		await this.clearCacheIfRemoved(removed);
	}

	private async clearCacheIfRemoved(removed: number): Promise<void> {
		if (removed > 0) {
			await this.clearCache();
		}
	}

	async byJwth(jwth: string): Promise<Session | undefined> {
		const orm = this.ormService.fork();
		return (await orm.Session.findOne({ where: { jwth } }));
	}

	async byUserID(userID: string): Promise<Array<Session>> {
		const orm = this.ormService.fork();
		return await orm.Session.find({ where: { user: userID } });
	}

	async byID(id: string): Promise<Session | undefined> {
		const orm = this.ormService.fork();
		return await orm.Session.findOneByID(id);
	}

	async remove(sessionID: string): Promise<void> {
		const session = await this.findSession(sessionID);
		if (session?.jwth) {
			this.jwthCache.delete(session.jwth);
		}
		this.evict(sessionID);
		const orm = this.ormService.fork();
		await orm.Session.removeByQueryAndFlush({ where: { sessionID } });
	}

	async removeUserSession(id: string, userID: string): Promise<void> {
		const orm = this.ormService.fork();
		const session = await orm.Session.findOneByID(id);
		if (session?.jwth) {
			this.jwthCache.delete(session.jwth);
		}
		await orm.Session.removeByQueryAndFlush({ where: { id, user: userID } });
	}

	async removeByJwth(jwth: string): Promise<void> {
		this.jwthCache.delete(jwth);
		const orm = this.ormService.fork();
		await orm.Session.removeByQueryAndFlush({ where: { jwth } });
	}

	async clear(): Promise<void> {
		this.jwthCache.clear();
		const orm = this.ormService.fork();
		await orm.Session.removeByQueryAndFlush({});
	}

	async count(): Promise<number> {
		const orm = this.ormService.fork();
		return orm.Session.count();
	}

	async clearCache(): Promise<void> {
		this.jwthCache.clear();
		for (const notify of this.events) {
			await notify.clearCache();
		}
	}

	registerNotify(notify: SessionNotifyEventObject): void {
		this.events.push(notify);
	}

	async isRevoked(jwth: string): Promise<boolean> {
		if (this.jwthCache.has(jwth)) {
			return false;
		}
		const session = await this.byJwth(jwth);
		if (session) {
			if (this.jwthCache.size >= SessionService.JWTH_CACHE_MAX) {
				// Evict the oldest entry (first inserted)
				const oldest = this.jwthCache.values().next().value;
				if (oldest !== undefined) {
					this.jwthCache.delete(oldest);
				}
			}
			this.jwthCache.add(jwth);
		}
		return !session;
	}

	async get(sessionID: string): Promise<SessionData | undefined> {
		const session = await this.getSession(sessionID);
		if (session) {
			return SessionService.toExpress(session);
		}
		return;
	}

	private static toExpress(session: Session): SessionData {
		return {
			cookie: JSON.parse(session.cookie),
			client: session.client,
			jwth: session.jwth,
			refreshHash: session.refreshHash,
			created: session.createdAt.valueOf(),
			userAgent: session.agent,
			sessionID: session.sessionID,
			passport: { user: session.user.idOrFail() }
		};
	}

	async createSubsonic(userID: string): Promise<Session | undefined> {
		const orm = this.ormService.fork();
		let session = (await orm.Session.findOne({ where: { user: userID, mode: SessionMode.subsonic } }));
		session ??= orm.Session.create({
			client: 'Subsonic Client',
			mode: SessionMode.subsonic,
			sessionID: `${userID}_subsonic`,
			agent: 'Subsonic Client',
			cookie: '{}'
		});
		const user = await orm.User.findOneOrFailByID(userID);
		await session.user.set(user);
		session.jwth = randomString(32);
		await orm.Session.persistAndFlush(session);
		return session;
	}
}
