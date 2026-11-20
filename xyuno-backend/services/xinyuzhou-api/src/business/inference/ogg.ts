import { BusinessError } from '../rules.js';
// Validate the container incrementally without decoding or expanding Opus to
// PCM. Lingxin may chain sentence streams and omit EOS before the next BOS.
export class OggOpusOutput {
    pending = Buffer.alloc(0);
    serial: number | null = null;
    sequence = 0;
    packet: Buffer[] = [];
    packetBytes = 0;
    headers = 0;
    audioPackets = 0;
    ended = false;
    invalid(): never {
        throw new BusinessError('upstream', 'unsupported_audio_format', '上游未返回完整的单声道 Ogg/Opus，请检查应用的设备音频配置。');
    }
    append(data: Buffer) {
        if (this.pending.length + data.length > 1024 * 1024)
            this.invalid();
        this.pending = Buffer.concat([this.pending, data]);
        while (this.pending.length >= 4) {
            const bytes = this.pending;
            if (bytes.toString('ascii', 0, 4) !== 'OggS')
                this.invalid();
            if (bytes.length < 27)
                return;
            if (bytes[4] !== 0 || bytes[5] & ~7)
                this.invalid();
            const segments = bytes[26], header = 27 + segments;
            if (bytes.length < header)
                return;
            const length = header + bytes.subarray(27, header).reduce((a, b) => a + b, 0);
            if (bytes.length < length)
                return;
            const serial = bytes.readUInt32LE(14), sequence = bytes.readUInt32LE(18), flags = bytes[5];
            if (flags & 2) {
                if (sequence !== 0 ||
                    this.packetBytes ||
                    (this.serial !== null && (this.headers < 2 || !this.audioPackets)))
                    this.invalid();
                this.serial = serial;
                this.sequence = 0;
                this.headers = 0;
                this.audioPackets = 0;
                this.ended = false;
            }
            if (this.serial !== serial ||
                sequence !== this.sequence++ ||
                this.ended ||
                !!(flags & 1) !== !!this.packetBytes)
                this.invalid();
            let offset = header;
            for (let i = 0; i < segments; i++) {
                const size = bytes[27 + i];
                this.packet.push(bytes.subarray(offset, offset + size));
                this.packetBytes += size;
                offset += size;
                if (this.packetBytes > 65536)
                    this.invalid();
                if (size === 255)
                    continue;
                const packet = Buffer.concat(this.packet);
                if (this.headers === 0) {
                    if (packet.length !== 19 ||
                        packet.toString('ascii', 0, 8) !== 'OpusHead' ||
                        packet[8] !== 1 ||
                        packet[9] !== 1 ||
                        packet[18] !== 0)
                        this.invalid();
                    this.headers++;
                }
                else if (this.headers === 1) {
                    if (packet.toString('ascii', 0, 8) !== 'OpusTags')
                        this.invalid();
                    this.headers++;
                }
                else {
                    if (!packet.length)
                        this.invalid();
                    this.audioPackets++;
                }
                this.packet = [];
                this.packetBytes = 0;
            }
            this.ended = !!(flags & 4);
            this.pending = bytes.subarray(length);
        }
    }
    finish() {
        if (this.pending.length ||
            this.packetBytes ||
            this.headers !== 2 ||
            !this.audioPackets)
            this.invalid();
    }
}
