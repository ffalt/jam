import { ObjectParametersType } from '../../modules/rest/decorators/object-parameters-type.js';
import { ObjectField } from '../../modules/rest/decorators/object-field.js';

@ObjectParametersType()
export class CredentialsParameters {
	@ObjectField({ description: 'User password', example: 'secret' })
	password!: string;

	@ObjectField({ description: 'User name', example: 'you' })
	username!: string;

	@ObjectField({ description: 'User client', example: 'JamBerry v1' })
	client!: string;

	@ObjectField({ nullable: true, description: 'Generate JSON Web Token', example: true })
	jwt?: boolean;
}

@ObjectParametersType()
export class RefreshParameters {
	@ObjectField({ description: 'Refresh Token', example: 'kH2sY8f0Q3vX9bL1mN4pR7tW6zC5aE0dG2jU8iO3yT1' })
	refreshToken!: string;
}
