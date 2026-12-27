var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var SessionService_1;
import { OrmService } from '../../modules/engine/services/orm.service.js';
import { ConfigService } from '../../modules/engine/services/config.service.js';
import { SessionMode } from '../../types/enums.js';
import { injectable, inject } from 'inversify';
import { Op } from 'sequelize';
import { randomString } from '../../utils/random.js';
import { generateJWT, generateRefreshToken, jwtHash } from '../../utils/jwt.js';
let SessionService = SessionService_1 = class SessionService {
    constructor() {
        this.events = [];
        this.jwthCache = new Set();
    }
    expired(data) {
        return data.expires ? (data.expires < new Date()) : false;
    }
    expiredData(data) {
        const now = Date.now();
        const expires = data.cookie.expires;
        if (expires && new Date(expires).valueOf() < now) {
            return true;
        }
        const absolute = this.absoluteExpires(data.created);
        return absolute !== undefined && absolute < now;
    }
    absoluteExpires(created) {
        const { absoluteMaxAge } = this.configService.env.session;
        return absoluteMaxAge > 0 ? (created ?? Date.now()) + absoluteMaxAge : undefined;
    }
    capExpires(session, expires) {
        const absolute = this.absoluteExpires(session.createdAt.valueOf());
        if (absolute === undefined) {
            return expires;
        }
        return (!expires || expires.valueOf() > absolute) ? new Date(absolute) : expires;
    }
    async exists(sessionID) {
        return !!(await this.getSession(sessionID));
    }
    async set(sid, data) {
        const orm = this.ormService.fork();
        let session = await this.getSession(sid);
        if (!data.passport.user) {
            if (session) {
                await orm.Session.removeAndFlush(session);
            }
            return;
        }
        const isNewSession = !session;
        session ?? (session = orm.Session.create({ sessionID: sid }));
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
    nextExpires(session, data) {
        if (!data.jwth) {
            return data.cookie.expires ?? undefined;
        }
        if (session.jwth === data.jwth) {
            return session.expires;
        }
        return this.refreshExpires();
    }
    refreshExpires() {
        const { refreshMaxAge } = this.configService.env.jwt;
        return refreshMaxAge > 0 ? new Date(Date.now() + refreshMaxAge) : undefined;
    }
    async touch(sid, data) {
        const expires = data.cookie.expires;
        if (!expires || data.jwth) {
            return;
        }
        const session = await this.getSession(sid);
        if (!session) {
            return;
        }
        const next = this.capExpires(session, new Date(expires));
        const interval = Math.min(SessionService_1.TOUCH_INTERVAL_MAX_MS, (data.cookie.originalMaxAge ?? 0) / 10);
        if (!next || (session.expires && (next.valueOf() - session.expires.valueOf()) < interval)) {
            return;
        }
        session.expires = next;
        session.cookie = JSON.stringify(data.cookie);
        const orm = this.ormService.fork();
        await orm.Session.persistAndFlush(session);
    }
    async refresh(refreshToken) {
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
    async handleRefreshReuse(hash) {
        const orm = this.ormService.fork();
        const session = await orm.Session.findOne({ where: { refreshHashPrevious: hash } });
        if (!session) {
            return;
        }
        const sinceRotation = Date.now() - (session.refreshRotatedAt ?? session.updatedAt).valueOf();
        if (sinceRotation > SessionService_1.REFRESH_REUSE_GRACE_MS) {
            await this.remove(session.sessionID);
        }
    }
    evict(sessionID) {
        for (const notify of this.events) {
            notify.evict(sessionID);
        }
    }
    async all() {
        const orm = this.ormService.fork();
        const sessions = await orm.Session.all();
        return sessions.map(session => SessionService_1.toExpress(session));
    }
    async getSession(sessionID) {
        const session = await this.findSession(sessionID);
        if (session && this.expired(session)) {
            await this.remove(sessionID);
            return;
        }
        return session;
    }
    async findSession(sessionID) {
        const orm = this.ormService.fork();
        return (await orm.Session.findOne({ where: { sessionID } })) ?? undefined;
    }
    async clearExpired() {
        const orm = this.ormService.fork();
        const removed = await orm.Session.removeByQueryAndFlush({ where: { expires: { [Op.lt]: new Date() } } });
        await this.clearCacheIfRemoved(removed);
    }
    async clearExpiredByUserID(userID) {
        const orm = this.ormService.fork();
        const removed = await orm.Session.removeByQueryAndFlush({ where: { user: userID, expires: { [Op.lt]: new Date() } } });
        await this.clearCacheIfRemoved(removed);
    }
    async clearCacheIfRemoved(removed) {
        if (removed > 0) {
            await this.clearCache();
        }
    }
    async byJwth(jwth) {
        const orm = this.ormService.fork();
        return (await orm.Session.findOne({ where: { jwth } }));
    }
    async byUserID(userID) {
        const orm = this.ormService.fork();
        return await orm.Session.find({ where: { user: userID } });
    }
    async byID(id) {
        const orm = this.ormService.fork();
        return await orm.Session.findOneByID(id);
    }
    async remove(sessionID) {
        const session = await this.findSession(sessionID);
        if (session?.jwth) {
            this.jwthCache.delete(session.jwth);
        }
        this.evict(sessionID);
        const orm = this.ormService.fork();
        await orm.Session.removeByQueryAndFlush({ where: { sessionID } });
    }
    async removeUserSession(id, userID) {
        const orm = this.ormService.fork();
        const session = await orm.Session.findOneByID(id);
        if (session?.jwth) {
            this.jwthCache.delete(session.jwth);
        }
        await orm.Session.removeByQueryAndFlush({ where: { id, user: userID } });
    }
    async removeByJwth(jwth) {
        this.jwthCache.delete(jwth);
        const orm = this.ormService.fork();
        await orm.Session.removeByQueryAndFlush({ where: { jwth } });
    }
    async clear() {
        this.jwthCache.clear();
        const orm = this.ormService.fork();
        await orm.Session.removeByQueryAndFlush({});
    }
    async count() {
        const orm = this.ormService.fork();
        return orm.Session.count();
    }
    async clearCache() {
        this.jwthCache.clear();
        for (const notify of this.events) {
            await notify.clearCache();
        }
    }
    registerNotify(notify) {
        this.events.push(notify);
    }
    async isRevoked(jwth) {
        if (this.jwthCache.has(jwth)) {
            return false;
        }
        const session = await this.byJwth(jwth);
        if (session) {
            if (this.jwthCache.size >= SessionService_1.JWTH_CACHE_MAX) {
                const oldest = this.jwthCache.values().next().value;
                if (oldest !== undefined) {
                    this.jwthCache.delete(oldest);
                }
            }
            this.jwthCache.add(jwth);
        }
        return !session;
    }
    async get(sessionID) {
        const session = await this.getSession(sessionID);
        if (session) {
            return SessionService_1.toExpress(session);
        }
        return;
    }
    static toExpress(session) {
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
    async createSubsonic(userID) {
        const orm = this.ormService.fork();
        let session = (await orm.Session.findOne({ where: { user: userID, mode: SessionMode.subsonic } }));
        session ?? (session = orm.Session.create({
            client: 'Subsonic Client',
            mode: SessionMode.subsonic,
            sessionID: `${userID}_subsonic`,
            agent: 'Subsonic Client',
            cookie: '{}'
        }));
        const user = await orm.User.findOneOrFailByID(userID);
        await session.user.set(user);
        session.jwth = randomString(32);
        await orm.Session.persistAndFlush(session);
        return session;
    }
};
SessionService.JWTH_CACHE_MAX = 10000;
SessionService.TOUCH_INTERVAL_MAX_MS = 60 * 60 * 1000;
SessionService.REFRESH_REUSE_GRACE_MS = 60 * 1000;
__decorate([
    inject(OrmService),
    __metadata("design:type", OrmService)
], SessionService.prototype, "ormService", void 0);
__decorate([
    inject(ConfigService),
    __metadata("design:type", ConfigService)
], SessionService.prototype, "configService", void 0);
SessionService = SessionService_1 = __decorate([
    injectable()
], SessionService);
export { SessionService };
//# sourceMappingURL=session.service.js.map