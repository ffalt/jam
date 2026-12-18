import { BaseRepository } from '../base/base.repository.js';
import { DBObjectType } from '../../types/enums.js';
import { basenameStripExtension } from '../../utils/fs-utils.js';
const scanKeyOfTagColumn = (column) => column;
export class TagRepository extends BaseRepository {
    constructor() {
        super(...arguments);
        this.objType = DBObjectType.tag;
    }
    createByScan(data, filename) {
        return this.create(TagRepository.scanData(data, filename));
    }
    applyScan(tag, data, filename) {
        const values = TagRepository.scanData(data, filename);
        const managed = tag;
        for (const field of managed._meta.fields) {
            if (!field.isRelation && !('primaryKey' in field.typeOptions)) {
                managed[field.name] = values[scanKeyOfTagColumn(field.name)];
            }
        }
    }
    static scanData(data, filename) {
        return {
            ...data,
            title: data.title ?? basenameStripExtension(filename),
            chapters: data.chapters ? JSON.stringify(data.chapters) : undefined
        };
    }
    buildOrder(_) {
        return [];
    }
    async buildFilter(_, __) {
        return {};
    }
}
//# sourceMappingURL=tag.repository.js.map