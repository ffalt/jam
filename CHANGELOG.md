# Changelog

All notable changes to this project will be documented in this file.

## [0.7.5](https://github.com/ffalt/jam/compare/v0.7.4...v0.7.5) (2027-01-01)

### Features

* **logo:** update jamberry logo ([5949a8c](https://github.com/ffalt/jam/commit/5949a8c6f0e338ae9316df6a382f70ff7ab8330b))

### Bug Fixes

* **orm:** remove cache with evictFromCache ([5ab43dd](https://github.com/ffalt/jam/commit/5ab43dd95232e387d8be0bedd26215ab728089e4))

## [0.7.4](https://github.com/ffalt/jam/compare/v0.7.3...v0.7.4) (2026-12-27)

### Features

* **auth:** short-lived JWTs with rotating refresh tokens and sliding sessions ([36b4f92](https://github.com/ffalt/jam/commit/36b4f9228c214ea14cec50b15727ad7762b1264f))

## [0.7.3](https://github.com/ffalt/jam/compare/v0.7.2...v0.7.3) (2026-12-18)

### Maintenance

* dependency and build updates only, no user facing changes

## [0.7.2](https://github.com/ffalt/jam/compare/v0.7.1...v0.7.2) (2026-12-18)

### Bug Fixes

* **worker:** skip unchanged metadata writes during refresh ([dc7f8e0](https://github.com/ffalt/jam/commit/dc7f8e05331326b5b3c01341aeaf06e356992a4a))

## [0.7.1](https://github.com/ffalt/jam/compare/v0.7.0...v0.7.1) (2026-11-26)

### Maintenance

* dependency and build updates only, no user facing changes

## [0.7.0](https://github.com/ffalt/jam/compare/v0.6.27...v0.7.0) (2026-11-24)

### Features

* **build:** use new config setup ([3722523](https://github.com/ffalt/jam/commit/3722523e3fa648d0599e6e1a496951cb84f32f51))
* **build:** use postgres as database ([2f939da](https://github.com/ffalt/jam/commit/2f939da918ff93522232a68f7f457b6d6bfe7b8e))
* **config:** add missing dist config row ([f36b799](https://github.com/ffalt/jam/commit/f36b799f6d1c12fd5fa0c35cd441abd99bf85999))
* **config:** simplify ([ba88c57](https://github.com/ffalt/jam/commit/ba88c5776113f7f9dcca9f39116f47718f8829d0))
* **docker:** docker compose configuration with elasticsearch ([fe62dae](https://github.com/ffalt/jam/commit/fe62dae421d166b2bcf3fdea4927bda64ce79b9f))

### Bug Fixes

* **config:** jam domain in env ([26fe7c4](https://github.com/ffalt/jam/commit/26fe7c451c1e26324a0a48bb082a7f45c083db4d))
* **docker:** use correct elasticsearch container name ([da76614](https://github.com/ffalt/jam/commit/da76614ffad76f0ed6a7f7193b0bf201dcc893ba))
* **limiter:** use Date.now for milliseconds ([45fa9da](https://github.com/ffalt/jam/commit/45fa9da5ccb2e1985bdacfcf96e528046c06b80c))
* **test:** ignore deploy directory in Jest config ffalt A minute ago ([ae5433d](https://github.com/ffalt/jam/commit/ae5433d7627115e47b8eeb8c8161584e419a123f))

# Changelog

All notable changes to this project will be documented in this file.

## History

* jamserve, jamberry and jam-dockerimage merged into the jam monorepo;
* see [jamserve](https://github.com/ffalt/jamserve/blob/main/CHANGELOG.md) and [jamberry](https://github.com/ffalt/jamberry/blob/main/CHANGELOG.md) for the changes of this and older releases.
