/** Fixed simulation time, independent of RAF frequency and playback speed. */
export class SimulationClock {
  readonly step = 1 / 60;
  frame = 0;
  private accumulator = 0;
  get time(): number { return this.frame * this.step; }
  reset(): void { this.frame = 0; this.accumulator = 0; }
  seek(time:number):void { this.frame=Math.max(0,Math.round(time/this.step));this.accumulator=0; }
  tick(advance: (dt: number, time: number) => void): void {
    // Commit the clock only if the simulation actually advanced.
    advance(this.step, (this.frame + 1) * this.step);
    this.frame++;
  }
  advance(realDelta: number, speed: number, run: (dt: number, time: number, render: boolean) => void): void {
    this.accumulator += Math.min(Math.max(realDelta, 0), 0.1) * Math.max(speed, 0);
    while (this.accumulator + 1e-10 >= this.step) {
      this.tick((dt,time)=>run(dt,time,this.accumulator+1e-10<2*this.step));
      this.accumulator -= this.step;
    }
  }
}
