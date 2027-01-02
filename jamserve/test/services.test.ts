import { EngineService } from '../src/modules/engine/services/engine.service.js';
import tmp from 'tmp';
import fse from 'fs-extra';
import { bindMockConfig, DBConfigs, getTestContainer } from './mock/mock.config.js';
import { resetDatabase, waitEngineStart } from './mock/mock.engine.js';
import { MockFeed1 } from './mock/mock.rss-feed.js';
import { Podcast } from '../src/entity/podcast/podcast.js';
import { mockNock, mockNockURL } from './mock/mock.nock.js';
import { Orm } from '../src/modules/engine/services/orm.service.js';
import { PodcastStatus, DBObjectType, ListType, SessionMode } from '../src/types/enums.js';
import nock from 'nock';
import { Op } from 'sequelize';
import { StateHelper } from '../src/entity/state/state.helper.js';
import { hashMD5 } from '../src/utils/md5.js';
import { User } from '../src/entity/user/user.js';
import { randomString } from '../src/utils/random.js';
import { describe, beforeEach, afterEach, expect, it, vi } from 'vitest';
import { Cookie } from 'express-session';
import { SessionData } from '../src/types/express.js';
import { jwtHash } from '../src/utils/jwt.js';

/*
Generate a cryptographically secure random salt string for testing.
Uses randomString utility instead of Math.random() to ensure proper entropy.
*/
function salt(length: number): string {
	return randomString(length);
}

describe.each(DBConfigs)('Services with %o', db => {
	let engine: EngineService;
	let orm: Orm;
	let dir: tmp.DirResult;
	let user: User;

	beforeEach(async () => {
		nock.cleanAll();

		dir = tmp.dirSync();
		bindMockConfig(dir.name, db);

		engine = getTestContainer().get(EngineService);
		await engine.init();
		await resetDatabase(engine.orm);
		await engine.start();
		await waitEngineStart(engine);
		orm = engine.orm.fork();
		user = await orm.User.oneOrFail({ where: { name: 'admin' } });
	});

	afterEach(async () => {
		await engine.stop();
		await fse.remove(dir.name);
	});

	describe('userService', () => {
		it('should auth the user by token', async () => {
			const session = await engine.session.createSubsonic(user.id);
			const s = salt(6);
			const token = hashMD5(`${session?.jwth}${s}`);
			const result = await engine.user.authSubsonicToken(orm, user.name, token, s);
			expect(result).toBeDefined();
			expect(result.id).toEqual(user.id);
		});
		it('should not auth the user with the wrong token', async () => {
			await expect(engine.user.authSubsonicToken(orm, user.name, 'wrong', 'wrong')).rejects.toMatchObject({ code: 40 });
			await expect(engine.user.authSubsonicToken(orm, ' ', 'wrong', 'wrong')).rejects.toMatchObject({ code: 10 });
			await expect(engine.user.authSubsonicToken(orm, user.name, '', 'wrong')).rejects.toMatchObject({ code: 10 });
			await expect(engine.user.authSubsonicToken(orm, user.name, 'wrong', '')).rejects.toMatchObject({ code: 40 });
			await expect(engine.user.authSubsonicToken(orm, 'non-existing', 'wrong', 'wrong')).rejects.toMatchObject({ code: 40 });
		});
	});

	describe('podcastService', () => {
		let podcast: Podcast;

		beforeEach(async () => {
			podcast = await engine.podcast.create(orm, mockNockURL('podcast.xml'));
		});

		it('should fail to refresh a podcast', async () => {
			await engine.podcast.refresh(orm, podcast);
			expect(podcast.errorMessage).toEqual(expect.stringMatching(/Nock: Disallowed net connec/));
		});

		it('should try to refresh a podcast', async () => {
			const scope = mockNock().get('/podcast.xml').reply(404);
			await engine.podcast.refresh(orm, podcast);
			expect(scope.isDone()).toBe(true); //  'No request has been made'
			expect(podcast.errorMessage).toEqual(expect.stringMatching(/Bad status code 404/));
		});

		it('should handle an invalid feed', async () => {
			const feed = '';
			const scope = mockNock()
				.get('/podcast.xml').reply(200, feed, { 'Content-Type': '' });
			await engine.podcast.refresh(orm, podcast);
			expect(podcast.status).toBe(PodcastStatus.error);
			expect(scope.isDone()).toBe(true); //  'No request has been made'
		});

		it('should refresh a podcast', async () => {
			const scope = mockNock()
				.get('/podcast.xml').reply(200, MockFeed1.xml, { 'Content-Type': 'application/xml; charset=utf-8' });
			await engine.podcast.refresh(orm, podcast);
			expect(scope.isDone()).toBe(true); //  'No request has been made'
			expect(podcast).toEqual(expect.objectContaining(MockFeed1.expected.podcast));
			expect(await podcast.episodes.count()).toBe(1);
			const items = await podcast.episodes.getItems();
			expect(items.at(0)).toEqual(expect.objectContaining(MockFeed1.expected.episode1));
		});

		it('should update a podcast', async () => {
			let scope = mockNock()
				.get('/podcast.xml').reply(200, MockFeed1.xml, { 'Content-Type': 'application/xml; charset=utf-8' });
			await engine.podcast.refresh(orm, podcast);
			expect(scope.isDone()).toBe(true); //  'No request has been made'
			scope = mockNock()
				.get('/podcast.xml').reply(200, MockFeed1.xml_update, { 'Content-Type': 'application/xml; charset=utf-8' });
			await engine.podcast.refresh(orm, podcast);
			expect(scope.isDone()).toBe(true); //  'No request has been made'

			expect(podcast).toEqual(expect.objectContaining(MockFeed1.expected.podcast));
			expect(await podcast.episodes.count()).toBe(2);
			const items = await podcast.episodes.getItems();
			expect(items.find(item => item.guid === MockFeed1.expected.episode1.guid)).toEqual(expect.objectContaining(MockFeed1.expected.episode1));
			expect(items.find(item => item.guid === MockFeed1.expected.episode2.guid)).toEqual(expect.objectContaining(MockFeed1.expected.episode2));
		});
	});

	describe('state/list avghighest', () => {
		it('should aggregate average rating in DB and ignore unrated entries', async () => {
			const genreA = orm.Genre.create({ name: 'Genre A' });
			const genreB = orm.Genre.create({ name: 'Genre B' });
			const genreC = orm.Genre.create({ name: 'Genre C' });
			const missingGenreID = orm.Genre.create({ name: 'Missing Genre ID' }).id;
			const unratedGenreID = orm.Genre.create({ name: 'Ignored Unrated ID' }).id;
			await orm.Genre.persistAndFlush([genreA, genreB, genreC]);

			const user2 = await engine.user.createUser(orm, 'avg-user', 'avg@localhost', 'test', false, true, false, false);
			const helper = new StateHelper(orm.em);
			await helper.rate(genreA.id, DBObjectType.genre, user, 5);
			await helper.rate(genreA.id, DBObjectType.genre, user2, 3);
			await helper.rate(genreB.id, DBObjectType.genre, user, 4);
			await helper.rate(genreB.id, DBObjectType.genre, user2, 4);
			await helper.rate(genreC.id, DBObjectType.genre, user, 5);
			await helper.rate(missingGenreID, DBObjectType.genre, user, 5);
			await helper.rate(unratedGenreID, DBObjectType.genre, user, 0);

			const ids = await helper.getAvgHighestDestIDs(DBObjectType.genre);
			expect(ids.slice(0, 2).sort((a, b) => a.localeCompare(b))).toEqual([genreC.id, missingGenreID].sort((a, b) => a.localeCompare(b)));
			expect(ids.slice(2).sort((a, b) => a.localeCompare(b))).toEqual([genreA.id, genreB.id].sort((a, b) => a.localeCompare(b)));
			expect(ids).not.toContain(unratedGenreID);
		});

		it('should apply avghighest ordering before filtering and pagination', async () => {
			const genreA = orm.Genre.create({ name: 'Avg Genre A' });
			const genreB = orm.Genre.create({ name: 'Avg Genre B' });
			const genreC = orm.Genre.create({ name: 'Avg Genre C' });
			const missingGenreID = orm.Genre.create({ name: 'Missing Genre ID List' }).id;
			await orm.Genre.persistAndFlush([genreA, genreB, genreC]);

			const user2 = await engine.user.createUser(orm, 'avg-list-user', 'avg-list@localhost', 'test', false, true, false, false);
			const helper = new StateHelper(orm.em);
			await helper.rate(genreA.id, DBObjectType.genre, user, 5);
			await helper.rate(genreA.id, DBObjectType.genre, user2, 3);
			await helper.rate(genreB.id, DBObjectType.genre, user, 5);
			await helper.rate(genreB.id, DBObjectType.genre, user2, 5);
			await helper.rate(genreC.id, DBObjectType.genre, user, 3);
			await helper.rate(missingGenreID, DBObjectType.genre, user, 5);

			const result = await orm.Genre.findList(ListType.avghighest, undefined, {
				where: { name: { [Op.in]: ['Avg Genre A', 'Avg Genre C'] } },
				offset: 0,
				limit: 1
			}, user.id);

			expect(result.total).toBe(2);
			expect(result.items.map(item => item.id)).toEqual([genreA.id]);
		});
	});

	describe('sessionService', () => {
		function makeCookie(expires: Date): Cookie {
			return { expires, originalMaxAge: expires.valueOf() - Date.now(), path: '/', httpOnly: true } as unknown as Cookie;
		}

		function makeSessionData(sessionID: string, expiresInMs: number, jwth?: string, refreshToken?: string): SessionData {
			return {
				sessionID,
				client: 'test client',
				userAgent: 'test agent',
				jwth,
				refreshHash: refreshToken ? jwtHash(refreshToken) : undefined,
				passport: { user: user.id },
				cookie: makeCookie(new Date(Date.now() + expiresInMs))
			};
		}

		async function createSession(sessionID: string, expires?: Date): Promise<void> {
			const session = orm.Session.create({ sessionID, client: 'test client', agent: 'test agent', cookie: '{}', mode: SessionMode.browser });
			session.expires = expires;
			await session.user.set(user);
			await orm.Session.persistAndFlush(session);
		}

		it('should remove expired sessions and keep the valid ones', async () => {
			await createSession('expired-session', new Date(Date.now() - 1000));
			await createSession('valid-session', new Date(Date.now() + 100_000));

			await engine.session.clearExpired();

			const sessions = await engine.session.byUserID(user.id);
			expect(sessions.map(session => session.sessionID)).toEqual(['valid-session']);
		});

		it('should keep sessions without an expiry date', async () => {
			await createSession('expired-session', new Date(Date.now() - 1000));
			await engine.session.createSubsonic(user.id);

			await engine.session.clearExpired();

			const sessions = await engine.session.byUserID(user.id);
			expect(sessions.map(session => session.mode)).toEqual([SessionMode.subsonic]);
		});

		it('should remove an expired session when it is requested', async () => {
			await createSession('expired-session', new Date(Date.now() - 1000));

			expect(await engine.session.getSession('expired-session')).toBeUndefined();
			expect(await engine.session.count()).toBe(0);
		});

		it('should remove the expired sessions of the user when a session is created', async () => {
			await createSession('expired-session', new Date(Date.now() - 1000));

			await engine.session.set('new-session', makeSessionData('new-session', 100_000));

			const sessions = await engine.session.byUserID(user.id);
			expect(sessions.map(session => session.sessionID)).toEqual(['new-session']);
		});

		it('should expire a jwt session with the refresh max age instead of the cookie max age', async () => {
			await engine.session.set('jwt-session', makeSessionData('jwt-session', 10 * engine.config.env.jwt.refreshMaxAge, 'jwt-hash'));

			const session = await engine.session.getSession('jwt-session');
			expect(session?.mode).toBe(SessionMode.jwt);
			expect(session?.expires?.valueOf()).toBeGreaterThan(Date.now());
			expect(session?.expires?.valueOf()).toBeLessThanOrEqual(Date.now() + engine.config.env.jwt.refreshMaxAge);
		});

		it('should cap the session expiry at the absolute max age', async () => {
			await engine.session.set('capped-session', makeSessionData('capped-session', 10 * engine.config.env.session.absoluteMaxAge));

			const session = await engine.session.getSession('capped-session');
			expect(session?.expires?.valueOf()).toBeLessThanOrEqual(session!.createdAt.valueOf() + engine.config.env.session.absoluteMaxAge);
		});

		it('should report session data as expired after the absolute max age', () => {
			const data = makeSessionData('old-session', 100_000);
			data.created = Date.now() - engine.config.env.session.absoluteMaxAge - 1;
			expect(engine.session.expiredData(data)).toBe(true);
			data.created = Date.now();
			expect(engine.session.expiredData(data)).toBe(false);
		});

		it('should extend a cookie session when it is touched', async () => {
			await engine.session.set('rolling-session', makeSessionData('rolling-session', 100_000));
			const before = (await engine.session.getSession('rolling-session'))?.expires?.valueOf() ?? 0;

			await engine.session.touch('rolling-session', makeSessionData('rolling-session', 500_000));

			const after = (await engine.session.getSession('rolling-session'))?.expires?.valueOf() ?? 0;
			expect(after).toBeGreaterThan(before);
		});

		it('should not write a touch that extends the session only a little', async () => {
			await engine.session.set('rolling-session', makeSessionData('rolling-session', 100_000));
			const before = (await engine.session.getSession('rolling-session'))?.expires?.valueOf();

			await engine.session.touch('rolling-session', makeSessionData('rolling-session', 100_500));

			expect((await engine.session.getSession('rolling-session'))?.expires?.valueOf()).toBe(before);
		});

		it('should issue new tokens and rotate the refresh token', async () => {
			await engine.session.set('jwt-session', makeSessionData('jwt-session', 100_000, 'jwt-hash', 'refresh-1'));

			const result = await engine.session.refresh('refresh-1');

			expect(result?.user.id).toBe(user.id);
			expect(result?.jwt).toBeDefined();
			expect(result?.refreshToken).not.toBe('refresh-1');
			const session = await engine.session.getSession('jwt-session');
			expect(session?.jwth).toBe(jwtHash(result!.jwt));
			expect(await engine.session.isRevoked('jwt-hash')).toBe(true);
			expect(await engine.session.refresh(result!.refreshToken)).toBeDefined();
		});

		it('should not expire a refreshed session when refresh and absolute max age are never', async () => {
			engine.config.env.jwt.refreshMaxAge = 0;
			engine.config.env.session.absoluteMaxAge = 0;
			await engine.session.set('jwt-session', makeSessionData('jwt-session', 100_000, 'jwt-hash', 'refresh-1'));

			const result = await engine.session.refresh('refresh-1');

			expect(result).toBeDefined();
			expect((await engine.session.getSession('jwt-session'))?.expires).toBeFalsy();
		});

		it('should not report old session data as expired when the absolute max age is never', () => {
			engine.config.env.session.absoluteMaxAge = 0;
			const data = makeSessionData('old-session', 100_000);
			data.created = Date.now() - 10 * 365 * 24 * 60 * 60 * 1000;

			expect(engine.session.expiredData(data)).toBe(false);
		});

		it('should let only one of two concurrent refreshes with the same token succeed', async () => {
			await engine.session.set('jwt-session', makeSessionData('jwt-session', 100_000, 'jwt-hash', 'refresh-1'));

			const results = await Promise.all([engine.session.refresh('refresh-1'), engine.session.refresh('refresh-1')]);

			const succeeded = results.filter(Boolean);
			expect(succeeded).toHaveLength(1);
			const session = await engine.session.getSession('jwt-session');
			expect(session?.refreshHash).toBe(jwtHash(succeeded[0]!.refreshToken));
		});

		it('should evict the session from the store cache when it is refreshed', async () => {
			const notify = { clearCache: vi.fn(async () => undefined), evict: vi.fn() };
			engine.session.registerNotify(notify);
			await engine.session.set('jwt-session', makeSessionData('jwt-session', 100_000, 'jwt-hash', 'refresh-1'));

			await engine.session.refresh('refresh-1');

			expect(notify.evict).toHaveBeenCalledWith('jwt-session');
		});

		it('should reject an unknown refresh token', async () => {
			expect(await engine.session.refresh('unknown')).toBeUndefined();
		});

		it('should reject a rotated refresh token and keep the session within the grace period', async () => {
			await engine.session.set('jwt-session', makeSessionData('jwt-session', 100_000, 'jwt-hash', 'refresh-1'));
			const result = await engine.session.refresh('refresh-1');

			expect(await engine.session.refresh('refresh-1')).toBeUndefined();
			expect(await engine.session.refresh(result!.refreshToken)).toBeDefined();
		});

		it('should revoke the session when a rotated refresh token is reused later', async () => {
			await engine.session.set('jwt-session', makeSessionData('jwt-session', 100_000, 'jwt-hash', 'refresh-1'));
			const result = await engine.session.refresh('refresh-1');
			const later = Date.now() + 120_000;
			const spy = vi.spyOn(Date, 'now').mockReturnValue(later);
			try {
				expect(await engine.session.refresh('refresh-1')).toBeUndefined();
			} finally {
				spy.mockRestore();
			}
			expect(await engine.session.getSession('jwt-session')).toBeUndefined();
			expect(await engine.session.refresh(result!.refreshToken)).toBeUndefined();
		});

		it('should reject a refresh token of an expired session', async () => {
			await engine.session.set('jwt-session', makeSessionData('jwt-session', 100_000, 'jwt-hash', 'refresh-1'));
			const session = await engine.session.getSession('jwt-session');
			session!.expires = new Date(Date.now() - 1000);
			await orm.Session.persistAndFlush(session!);

			expect(await engine.session.refresh('refresh-1')).toBeUndefined();
			expect(await engine.session.count()).toBe(0);
		});

		it('should keep the expiry of a jwt session when it is stored again', async () => {
			await engine.session.set('jwt-session', makeSessionData('jwt-session', 100_000, 'jwt-hash'));
			const expires = (await engine.session.getSession('jwt-session'))?.expires;

			await engine.session.set('jwt-session', makeSessionData('jwt-session', 100_000, 'jwt-hash'));

			expect((await engine.session.getSession('jwt-session'))?.expires?.valueOf()).toBe(expires?.valueOf());
		});
	});
});
