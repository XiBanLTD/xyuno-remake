import type {PoolClient} from 'pg';
import type {Database} from '../database.js';
import type {DeliveryPosition,GenerationStore,GenerationRow,GenerationLookupRow,GenerationSubmission} from '../../business/ports/generation-reviews.js';

class PgGenerationTransaction {
    constructor(private readonly client:PoolClient) {}
    async enabled() {
        return (await this.client.query<{enabled:boolean}>('SELECT enabled FROM case_archive_settings WHERE singleton')).rows[0]?.enabled===true;
    }
    async lockOwner(tenant:string,owner:string) {
        return (await this.client.query("SELECT id FROM accounts WHERE tenant_id=$1 AND id=$2 AND product_status='active' FOR UPDATE",[tenant,owner])).rows.length===1;
    }
    async find(owner:string,source:string,version:number) {
        return (await this.client.query<GenerationRow>(`SELECT id,status,source_version::float8,
          jsonb_build_object('input_text',input_text,'input_images',input_images,'generated_text',generated_text,'generated_images',generated_images,'generated_audio',generated_audio) material
          FROM generation_reviews WHERE account_id=$1 AND source_id=$2 AND source_version=$3`,[owner,source,version])).rows[0];
    }
    async latest(owner:string,source:string) {
        return (await this.client.query<{version:number}>(`SELECT source_version::float8 AS version FROM generation_reviews
          WHERE account_id=$1 AND source_id=$2 ORDER BY source_version DESC LIMIT 1`,[owner,source])).rows[0]?.version;
    }
    async retain(id:string,owner:string,assets:string[],generated:string[],audio:string[] = []) {
        const r=await this.client.query(`WITH eligible AS (SELECT id FROM assets WHERE id=ANY($3::text[])
          AND account_id=$2 AND status='ready' AND CASE WHEN id=ANY($5::text[]) THEN object_key LIKE '%.wav' ELSE object_key NOT LIKE '%.wav' END AND (NOT(id=ANY($4::text[])) OR NOT EXISTS
            (SELECT 1 FROM asset_references ref WHERE ref.asset_id=assets.id)) ORDER BY id FOR UPDATE)
          INSERT INTO case_archive_assets(review_id,asset_id) SELECT $1,id FROM eligible RETURNING asset_id`,[id,owner,assets,generated,audio]);
        return r.rows.length;
    }
    async supersede(owner:string,source:string) {
        await this.client.query(`UPDATE generation_reviews SET status='cancelled',decided_at=now()
            WHERE account_id=$1 AND source_id=$2 AND status='pending'`,[owner,source]);
    }
    async create(id:string,v:GenerationSubmission) {
        await this.client.query(`INSERT INTO generation_reviews(id,account_id,source_id,source_version,input_text,input_images,generated_text,generated_images,generated_audio)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[id,v.account_id,v.source_id,v.source_version,v.input_text,v.input_images,v.generated_text,v.generated_images,v.generated_audio??[]]);
    }
}
export class PgGenerationStore implements GenerationStore {
    constructor(private readonly db:Database) {}
    transaction<T>(run:(tx:PgGenerationTransaction)=>Promise<T>) {
        return this.db.transaction(client=>run(new PgGenerationTransaction(client)));
    }
    async lookup(tenant:string,ids:string[]) {
        return (await this.db.query<GenerationLookupRow>(`SELECT r.id,r.status,r.source_id,r.source_version::float8,r.decided_at,
          jsonb_build_object('input_text',r.input_text,'input_images',r.input_images,'generated_text',r.generated_text,'generated_images',r.generated_images,'generated_audio',r.generated_audio) material
          FROM generation_reviews r JOIN accounts a ON a.id=r.account_id
          WHERE a.tenant_id=$1 AND a.product_status='active' AND r.id=ANY($2::text[]) ORDER BY r.id`,[tenant,ids])).rows;
    }
    async delivered(owner:string,after:DeliveryPosition|null,limit:number) {
        return (await this.db.query<Awaited<ReturnType<GenerationStore['delivered']>>[number]>(`SELECT r.id,r.source_id,r.source_version::float8,r.generated_text,r.generated_images,r.decided_at,
            to_char(r.decided_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS decided_key,
            COALESCE((SELECT jsonb_agg(jsonb_build_object('id',s.id,'width',s.width,'height',s.height,'object_key',s.object_key) ORDER BY i.n)
              FROM unnest(r.generated_images) WITH ORDINALITY AS i(id,n)
              JOIN case_archive_assets ref ON ref.review_id=r.id AND ref.asset_id=i.id
              JOIN assets s ON s.id=ref.asset_id AND s.status='ready'),'[]') AS assets,
            COALESCE((SELECT jsonb_agg(jsonb_build_object('id',s.id,'object_key',s.object_key) ORDER BY i.n)
              FROM unnest(r.generated_audio) WITH ORDINALITY AS i(id,n)
              JOIN case_archive_assets ref ON ref.review_id=r.id AND ref.asset_id=i.id
              JOIN assets s ON s.id=ref.asset_id AND s.status='ready'),'[]') AS audio
            FROM generation_reviews r JOIN accounts a ON a.id=r.account_id WHERE r.account_id=$1 AND a.product_status='active'
            AND r.status='approved' AND ($2::timestamptz IS NULL OR (r.decided_at,r.id)>($2::timestamptz,$3::text))
            ORDER BY r.decided_at,r.id LIMIT $4`,[owner,after?.decided_key??null,after?.id??null,limit])).rows;
    }
}
