/** The recovery scan: right away, then every two seconds. One scan at a time; stopping waits for the one in flight. */
export class PaymentRecovery {
    private timer: ReturnType<typeof setInterval> | undefined;
    private scan: Promise<unknown> | undefined;
    private stopped = false;
    constructor(private readonly work: { sweep(): Promise<unknown>; stop(): Promise<unknown> }, private readonly intervalMs = 2000) { }
    get running() { return this.timer !== undefined; }
    start() {
        if (this.timer || this.stopped) return;
        const tick = () => {
            if (this.scan || this.stopped) return;
            this.scan = this.work.sweep().catch(() => console.warn('payment_recovery_scan_failed')).finally(() => { this.scan = undefined; });
        };
        this.timer = setInterval(tick, this.intervalMs);
        this.timer.unref();
        tick();
    }
    /** Stops for good: the order's own in-flight work finishes, but no new request is started. */
    async stop() {
        this.stopped = true;
        clearInterval(this.timer);
        this.timer = undefined;
        await Promise.allSettled([this.scan, this.work.stop()]);
    }
}
