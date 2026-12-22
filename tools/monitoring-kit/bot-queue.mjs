// Only the independent sender's private SQLite database. No connection to the
// application's stores. A single stored batch survives key changes and restarts.
import {DatabaseSync} from 'node:sqlite';
import {randomBytes} from 'node:crypto';
import {lstatSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {parseJson} from './input.mjs';

function demand(ok){if(!ok)throw Error('check_bot_queue');}
export function openBotQueue(folder,plan,{initialize=false}={}){
  demand(typeof plan==='string'&&/^[a-f0-9]{64}$/.test(plan)&&realpathSync(folder)===folder);
  const dir=lstatSync(folder),file=join(folder,'bot.sqlite');
  demand(dir.isDirectory()&&dir.uid===process.getuid()&&!(dir.mode&0o077));
  const info=lstatSync(file,{throwIfNoEntry:false});
  if(initialize)demand(!info&&(process.umask()&0o077)===0o077);
  else demand(info?.isFile()&&info.nlink===1&&info.uid===process.getuid()&&!(info.mode&0o077)&&
    info.size>0&&info.size<=1024*1024);
  const db=new DatabaseSync(file);
  try{
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA busy_timeout=150; PRAGMA max_page_count=256');
    if(initialize){
      db.exec('CREATE TABLE spool(id INTEGER PRIMARY KEY CHECK(id=1),plan TEXT,stream TEXT,seq INTEGER,last INTEGER,body TEXT) STRICT');
      db.prepare('INSERT INTO spool VALUES(1,?,?,1,0,NULL)').run(plan,randomBytes(16).toString('hex'));
    }
    const select=db.prepare('SELECT stream,seq,last,body FROM spool WHERE id=1 AND plan=?');
    const row=()=>{
      const r=select.get(plan);
      demand(r&&/^[a-f0-9]{32}$/.test(r.stream)&&Number.isSafeInteger(r.seq)&&r.seq>0&&
        Number.isSafeInteger(r.last)&&r.last%300000===0&&r.last>=0&&
        (r.body===null||Buffer.byteLength(r.body)<=2048));
      return r;
    };
    row();
    return {
      read(){
        const r=row();
        return {stream:r.stream,nextSequence:r.seq,lastWindow:r.last,
          pending:r.body===null?null:parseJson(Buffer.from(r.body))};
      },
      save(batch){
        const body=JSON.stringify(batch);
        demand(batch.plan_revision===plan&&Buffer.byteLength(body)<=2048);
        const result=db.prepare('UPDATE spool SET body=? WHERE id=1 AND plan=? AND stream=? AND seq=? AND body IS NULL AND last<?')
          .run(body,plan,batch.stream_id,batch.sequence,batch.events[0].sample.window_end);
        demand(result.changes===1);
      },
      confirm(seq,window){
        const r=row();
        demand(r.body&&seq===r.seq&&window>r.last&&parseJson(Buffer.from(r.body)).events[0].sample.window_end===window);
        demand(db.prepare('UPDATE spool SET body=NULL,seq=seq+1,last=? WHERE id=1 AND plan=? AND seq=? AND body=?')
          .run(window,plan,seq,r.body).changes===1);
      },
      close(){db.close();}
    };
  }catch(e){db.close();throw e;}
}
