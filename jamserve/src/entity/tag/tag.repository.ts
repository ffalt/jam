import { BaseRepository } from '../base/base.repository.js';
import { Tag } from './tag.js';
import { DBObjectType } from '../../types/enums.js';
import { User } from '../user/user.js';
import { AudioScanResult } from '../../modules/audio/audio.module.js';
import { basenameStripExtension } from '../../utils/fs-utils.js';
import { DefaultOrderParameters } from '../base/base.parameters.js';
import { FindOptions, OrderItem } from 'sequelize';
import { ManagedEntity } from '../../modules/orm/definitions/managed-entity.js';
import { Base } from '../base/base.js';

type TagColumn = Exclude<keyof Tag, keyof Base | 'episode' | 'track'>;

const scanKeyOfTagColumn = (column: TagColumn): keyof AudioScanResult => column;

export class TagRepository extends BaseRepository<Tag, void, DefaultOrderParameters> {
	objType = DBObjectType.tag;

	createByScan(data: AudioScanResult, filename: string): Tag {
		return this.create(TagRepository.scanData(data, filename));
	}

	applyScan(tag: Tag, data: AudioScanResult, filename: string): void {
		const values = TagRepository.scanData(data, filename);
		const managed = tag as unknown as ManagedEntity;
		for (const field of managed._meta.fields) {
			if (!field.isRelation && !('primaryKey' in field.typeOptions)) {
				managed[field.name] = values[scanKeyOfTagColumn(field.name as TagColumn)];
			}
		}
	}

	private static scanData(data: AudioScanResult, filename: string): AudioScanResult {
		return {
			...data,
			title: data.title ?? basenameStripExtension(filename),
			chapters: data.chapters ? JSON.stringify(data.chapters) : undefined
		};
	}

	buildOrder(_?: DefaultOrderParameters): Array<OrderItem> {
		return [];
	}

	async buildFilter(_?: unknown, __?: User): Promise<FindOptions<Tag>> {
		return {};
	}
}
