// One fresh host stream per trial. Its first 1,440 samples fit without
// pruning. A hot-row count alone drops by 512 at the first archive.
export function hostInventory(stream,expected){
  const {rows:hot,archive}=stream??{};
  const {blocks,archived,pruned,hotLimit}=archive??{};
  const expectedBlocks=expected>1024?1:0;
  if(!Number.isInteger(expected)||expected<1||expected>1440||hotLimit!==1024||
    blocks!==expectedBlocks||archived!==512*blocks||pruned!==0||hot!==expected-archived)
    throw Error('invalid_host_inventory');
  return {hot,hotLimit,blocks,archived,pruned};
}
