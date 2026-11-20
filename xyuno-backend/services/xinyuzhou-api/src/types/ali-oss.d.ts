declare module 'ali-oss' {
    import type { Readable } from 'node:stream';
    interface Options {
        accessKeyId: string;
        accessKeySecret: string;
        stsToken?: string;
        bucket: string;
        endpoint: string;
        secure: boolean;
        timeout: number;
    }
    export default class OSS {
        constructor(options: Options);
        put(key: string, data: Buffer, options: {
            headers: Record<string, string>;
        }): Promise<unknown>;
        signatureUrl(key: string, options: {
            expires: number;
            method: string;
        }): string;
        getStream(key: string): Promise<{
            stream: Readable;
            res?: {
                headers?: Record<string, string | number | undefined>;
            };
        }>;
        delete(key: string): Promise<unknown>;
    }
}
