"""Interactive owner only. Select the already verified old locator without echoing it."""
import os
import sys
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parent))
import field

def rotate():
    field.require(len(sys.argv)==1 and sys.stdin.isatty() and sys.stdout.isatty())
    operator,_=field.select(field.CANDIDATE)
    # Private locator arrives through a dedicated pipe, never via arguments or environment.
    with os.fdopen(3,'rb') as pipe:
        old=pipe.read(33)
    field.require(len(old)==32 and all(c in b'0123456789abcdef' for c in old))
    operator.pilot_id=lambda:old.decode('ascii')
    operator.main(['rotate-production'])

if __name__=='__main__':
    try:
        rotate()
    except (Exception,KeyboardInterrupt):
        sys.exit('mily-os 轮换未确认，请先刷新现场记录。')
