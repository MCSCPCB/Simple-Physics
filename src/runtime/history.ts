export interface SimulationSnapshot {
  variables:Record<string,any>; time:number; seed?:number;
  slots?:unknown[]; curve?:SimulationSnapshot;
}

function checkpointBytes(snapshot:SimulationSnapshot):number {
  if(!snapshot.slots)return JSON.stringify(snapshot).length*2;
  let bytes=128+snapshot.slots.length*16;
  for(const value of snapshot.slots){
    if(value&&typeof value==='object')bytes+=128+JSON.stringify(value).length*2;
    else if(typeof value==='string')bytes+=value.length*2;
  }
  return bytes+(snapshot.curve?checkpointBytes(snapshot.curve):0);
}

/** Editor-only checkpoints. Frame zero is retained; older intermediate entries
 * are evicted under the memory budget and can be deterministically recomputed. */
export class PreviewHistory {
  private entries=new Map<number,{snapshot:SimulationSnapshot;bytes:number}>();
  private bytes=0;
  constructor(readonly budget=32*1024*1024) {}
  clear(){this.entries.clear();this.bytes=0;}
  put(frame:number,snapshot:SimulationSnapshot){
    const bytes=checkpointBytes(snapshot);
    // The initial state is required for replay. If an additional checkpoint
    // cannot fit alongside it, recompute that interval instead of exceeding the budget.
    if(frame!==0&&bytes+(this.entries.get(0)?.bytes??0)>this.budget)return;
    this.bytes-=this.entries.get(frame)?.bytes??0;
    this.entries.set(frame,{snapshot,bytes});this.bytes+=bytes;
    for(const [key,value]of this.entries){
      if(this.bytes<=this.budget)break;
      if(key===0||key===frame)continue;
      this.entries.delete(key);this.bytes-=value.bytes;
    }
  }
  at(frame:number){
    let chosen=-1;
    for(const key of this.entries.keys())if(key<=frame&&key>chosen)chosen=key;
    return chosen<0?undefined:{frame:chosen,snapshot:this.entries.get(chosen)!.snapshot};
  }
  truncate(frame:number){
    for(const[key,value]of this.entries)if(key>frame){this.entries.delete(key);this.bytes-=value.bytes;}
  }
  get sizeBytes(){return this.bytes;}
}
