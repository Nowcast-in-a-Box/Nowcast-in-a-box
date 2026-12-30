"""Desktop OPERA + DPC VMI live reader. Credentials stay on the host."""
import base64, json, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import numpy as np
import zarr
from pyproj import Transformer

root = Path.home()/'.nib'/'arco-italy-v2'
root.mkdir(parents=True,exist_ok=True)
step = np.timedelta64(5,'m')
def stamp(t):
    return str(t.astype('datetime64[m]')).replace(':','')
def write(file, value):
    tmp=file.with_suffix('.tmp')
    with tmp.open('wb') as f:
        if isinstance(value,np.ndarray): np.save(f,value)
        else: f.write(json.dumps(value).encode())
    tmp.replace(file)

def connect():
    a=json.loads((root.parent/'arcodatahub.json').read_text())
    token=base64.b64encode((a['username']+':'+a['access_key']).encode()).decode()
    store=zarr.storage.FsspecStore.from_url('https://api.arcodatahub.com/S3/opera-plus-it-vmi.zarr',read_only=True,storage_options={'headers':{'Authorization':'Basic '+token}})
    ds=zarr.open_group(store,mode='r',zarr_format=3)
    latest=np.datetime64(ds.attrs['last_valid'],'m')
    times=ds['time']; first=times[0]
    x,y=ds['x'][:],ds['y'][:]
    xx,yy=Transformer.from_crs(4326,3035,always_xy=True).transform(11.5,45)
    i,j=np.argmin(abs(y-yy)),np.argmin(abs(x-xx))
    if (x[j],y[i],x[j+1]-x[j],y[i+1]-y[i]) != (4439500,2433500,1000,-1000):
        raise ValueError("OPERA grid changed")
    index=int((latest-first)/step)
    valid_times=times[max(0,index-288):index+1]
    def scan(t):
        file=root/(stamp(t)+'.npy')
        if not file.exists():
            idx=int((t-first)/step)
            if idx<0 or idx>=times.shape[0] or valid_times[idx-index-1]!=t: raise ValueError('Missing time')
            v=ds['vmi'][int(idx),i-320:i+320,j-320:j+320].copy()
            if y[1]>y[0]: v=v[::-1]
            v[v==-9998]=0
            v[(v<-100)|(v>100)]=np.nan
            if not np.isfinite(v).any(): raise ValueError('No valid cells')
            print(t,np.nanmin(v),np.nanmax(v),np.isfinite(v).mean(),flush=True)
            write(file,v)
        return np.maximum(np.load(file)[96:-96,96:-96],0)
    return latest,scan


if __name__ == "__main__":
    import fcntl
    lock=(root/'worker.lock').open('w')
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    def retry(call):
        for attempt in range(3):
            try:
                return call()
            except Exception:
                if attempt==2:
                    raise
                time.sleep(2**attempt)
    latest,scan=retry(connect)
    previous=sorted(root.glob("????-??-??T????.npy"))
    def download(offset):
        retry(lambda: scan(latest-offset*step))
    with ThreadPoolExecutor(3) as pool:
        list(pool.map(download,range(3)))
        list(pool.map(download,range(3,23)))
    for file in previous:
        if file.stem < stamp(latest-step*288):
            file.unlink()
