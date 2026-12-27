var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
import { ObjectParametersType } from '../../modules/rest/decorators/object-parameters-type.js';
import { ObjectField } from '../../modules/rest/decorators/object-field.js';
let CredentialsParameters = class CredentialsParameters {
};
__decorate([
    ObjectField({ description: 'User password', example: 'secret' }),
    __metadata("design:type", String)
], CredentialsParameters.prototype, "password", void 0);
__decorate([
    ObjectField({ description: 'User name', example: 'you' }),
    __metadata("design:type", String)
], CredentialsParameters.prototype, "username", void 0);
__decorate([
    ObjectField({ description: 'User client', example: 'JamBerry v1' }),
    __metadata("design:type", String)
], CredentialsParameters.prototype, "client", void 0);
__decorate([
    ObjectField({ nullable: true, description: 'Generate JSON Web Token', example: true }),
    __metadata("design:type", Boolean)
], CredentialsParameters.prototype, "jwt", void 0);
CredentialsParameters = __decorate([
    ObjectParametersType()
], CredentialsParameters);
export { CredentialsParameters };
let RefreshParameters = class RefreshParameters {
};
__decorate([
    ObjectField({ description: 'Refresh Token', example: 'kH2sY8f0Q3vX9bL1mN4pR7tW6zC5aE0dG2jU8iO3yT1' }),
    __metadata("design:type", String)
], RefreshParameters.prototype, "refreshToken", void 0);
RefreshParameters = __decorate([
    ObjectParametersType()
], RefreshParameters);
export { RefreshParameters };
//# sourceMappingURL=auth.parameters.js.map