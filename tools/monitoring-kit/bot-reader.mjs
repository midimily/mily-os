// vite-ai only. Dedicated read-only clients with server-side deadlines.
// No scheduling, business write, message dispatch, or fallback to a table scan.
function check(ok){if(!ok)throw Error('incomplete_bot_source');}
export function botReader({business,gateway,tenants,ready}){
  check(Array.isArray(tenants)&&tenants.length>0&&tenants.length<=100&&
    tenants.every(id=>typeof id==='string'&&id.length>0&&id.length<=64));
  const authorizedTenants=new Set(tenants);
  return async function collect({from,until,limit}){
    check(limit===2001&&Number.isSafeInteger(from)&&Number.isSafeInteger(until)&&
      until-from===300000&&until%300000===0&&ready()===true);
    const deliveries=await business.botMonitorDelivery.findMany({
      where:{createdAt:{gte:new Date(from),lt:new Date(until)},run:{tenantId:{in:[...authorizedTenants]}}},
      select:{createdAt:true,status:true,simulation:true,dispatchId:true,run:{select:{tenantId:true}}},
      take:limit
    });
    check(Array.isArray(deliveries)&&deliveries.length<limit&&ready()===true);
    const ids=new Set();
    for(const item of deliveries){
      check(authorizedTenants.has(item.run.tenantId)&&typeof item.simulation==='boolean'&&
        item.createdAt instanceof Date&&item.createdAt.getTime()>=from&&item.createdAt.getTime()<until&&
        typeof item.dispatchId==='string'&&item.dispatchId.length>0&&!ids.has(item.dispatchId));
      ids.add(item.dispatchId);
    }
    const outgoing=deliveries.filter(x=>!x.simulation);
    const matched=new Map();
    if(outgoing.length){
      const rows=await gateway.wecomBotDispatch.findMany({
        where:{id:{in:outgoing.map(r=>r.dispatchId)},tenantId:{in:[...authorizedTenants]}},
        select:{id:true,tenantId:true,status:true,simulation:true},take:outgoing.length
      });
      for(const dispatch of rows){
        check(authorizedTenants.has(dispatch.tenantId)&&ids.has(dispatch.id)&&!matched.has(dispatch.id));
        matched.set(dispatch.id,dispatch);
      }
    }
    check(ready()===true);
    return {complete:true,authorizedTenants:new Set(authorizedTenants),rows:outgoing.map(r=>({
      tenantId:r.run.tenantId,dispatchId:r.dispatchId,createdAt:r.createdAt.getTime(),status:r.status,
      simulation:r.simulation,dispatch:matched.get(r.dispatchId)??null
    }))};
  };
}
