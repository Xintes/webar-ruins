import cv2,numpy as np,json, pathlib, shutil
from PIL import Image,ImageDraw,ImageFont
import argparse
parser=argparse.ArgumentParser(description='Prepare winter tower references from the supplied 2026-11-28 JPGs.')
parser.add_argument('photos',type=pathlib.Path)
parser.add_argument('repo',type=pathlib.Path)
args=parser.parse_args()
ROOT=args.repo.resolve(); src=args.photos.resolve(); old=ROOT/'server'; out=old/'track_refs/tower_winter_calibration'; out.mkdir(parents=True,exist_ok=True); (ROOT/'spatial-test/winter').mkdir(parents=True,exist_ok=True)
# Coordinates hand-marked on the supplied display images; use only main planar facade.
# name, display size, facade, polygon (inset), two upper masonry corners (A,B).
D=[
('102414',(1408,1056),'a',[(777,430),(967,196),(996,842),(854,916),(815,862),(778,781)],[(770,423),(972,183)]),
('102503',(1408,1056),'a',[(529,357),(817,125),(835,873),(614,849),(550,801),(520,698)],[(519,346),(828,108)]),
('102508',(1056,1408),'a',[(434,484),(739,233),(743,1007),(539,987),(464,949),(433,830)],[(423,478),(750,218)]),
('102541',(1056,1408),'b',[(323,119),(823,370),(864,650),(834,758),(722,1000),(387,1048),(294,1024),(303,474)],[(312,105),(833,363)]),
('102545',(1408,1056),'b',[(310,18),(804,256),(841,758),(722,863),(387,949),(289,922)],[(300,0),(820,246)]),
('102626',(1056,1408),'c',[(337,518),(701,435),(725,1001),(616,1000),(578,974),(566,791),(547,791),(547,961),(482,950),(364,902)],[(330,507),(715,425)]),
('102630',(1408,1056),'c',[(645,353),(1010,259),(1031,825),(895,823),(869,614),(862,614),(864,794),(795,790),(655,746)],[(635,347),(1025,247)]),
('102658',(1408,1056),'c',[(765,270),(1143,118),(1177,840),(1050,865),(988,650),(961,650),(960,862),(881,830),(767,737)],[(759,257),(1161,101)]),
]
# Holdout photos are never included in the reference set.
hold={'102408':'a','102632':'c','102653':'c'}
labels={'a':'A · открытая арка слева','b':'B · открытая арка справа','c':'C · фасад с закрытым арочным окном'}
manifest=json.loads((old/'track_zones.json').read_text()); views=[]; metadata={}; detector=cv2.SIFT_create(nfeatures=0,contrastThreshold=.025)
for name,(w,h),face,poly,anchors in D:
 p=src/f'IMG20261128{name}.jpg'; img=cv2.imread(str(p)); ih,iw=img.shape[:2]; factor=min(1,1600/iw,1600/ih); img=cv2.resize(img,(round(iw*factor),round(ih*factor)),interpolation=cv2.INTER_AREA); H,W=img.shape[:2]; scale=np.array([W/w,H/h]); mask=np.zeros((H,W),np.uint8); pts=np.rint(np.array(poly)*scale).astype(np.int32); cv2.fillPoly(mask,[pts],255)
 # Reject snow/sky and dark deep recesses only conservatively; polygon already excludes background.
 # Keep real masonry mortar and texture unchanged.
 mask=cv2.erode(mask,np.ones((7,7),np.uint8)); x,y,rw,rh=cv2.boundingRect(mask); gray=cv2.cvtColor(img,cv2.COLOR_BGR2GRAY); kps,desc=detector.detectAndCompute(gray[y:y+rh,x:x+rw],mask[y:y+rh,x:x+rw]); order=sorted(range(len(kps)),key=lambda i:kps[i].response,reverse=True)[:1600]; desc=desc[order]; points=np.float32([(kps[i].pt[0]+x,kps[i].pt[1]+y) for i in order]); vid=face+'_'+name
 # Preserve source pixels in full frame, alpha mask indicates valid features.
 cv2.imwrite(str(out/f'{vid}.png'),np.dstack((img,mask)),[cv2.IMWRITE_PNG_COMPRESSION,6]); np.savez_compressed(out/f'{vid}-sift.npz',points=points,descriptors=desc,region=np.array([x,y,rw,rh]),image_size=np.array([W,H]),algorithm=np.array('SIFT'),norm=np.array(cv2.NORM_L2))
 # Transparent overlay shows only two architectural points and their connecting baseline, no false 2D wall.
 overlay=np.zeros((H,W,4),np.uint8); a,b=np.rint(np.array(anchors)*scale).astype(int); cv2.line(overlay,tuple(a),tuple(b),(70,255,170,240),4,cv2.LINE_AA)
 for point,letter in [(a,'A'),(b,'B')]:
  cv2.circle(overlay,tuple(point),12,(0,255,255,255),3,cv2.LINE_AA); pos=(int(point[0]+14),max(25,int(point[1]+30))); cv2.putText(overlay,letter,pos,cv2.FONT_HERSHEY_SIMPLEX,1.1,(0,255,255,255),3,cv2.LINE_AA)
 cv2.imwrite(str(out/f'{vid}-anchors.png'),overlay); views.append({'id':vid,'label':labels[face]+' · '+name,'image':vid+'.png','overlay':vid+'-anchors.png','features':vid+'-sift.npz','roi':[x/W,y/H,rw/W,rh/H]}); metadata[vid]={'face':face,'points':[a.tolist(),b.tolist()],'size':[W,H]}; print(vid,len(points))
manifest['tower_winter_calibration']={'label':'Реальная башня · зимняя база (8 ракурсов)','roi':[0,0,1,1],'views':views}; (ROOT/'server/track_zones.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n'); (ROOT/'spatial-test/winter/views.json').write_text(json.dumps(metadata,ensure_ascii=False,indent=2)+'\n')
# Make a diagnostic contact sheet with transparent mask highlighted, original photo intact.
canvas=Image.new('RGB',(1200,((len(D)+2)//3)*350),'#18252c'); dr=ImageDraw.Draw(canvas); font=ImageFont.load_default()
for i,(name,_,face,_,_) in enumerate(D):
 vid=face+'_'+name; im=cv2.imread(str(out/f'{vid}.png'),-1); rgb=im[:,:,:3].copy(); valid=im[:,:,3]>0; rgb[~valid]=(rgb[~valid]*.35).astype(np.uint8); rgb[valid]=np.clip(rgb[valid]*.82+np.array([18,42,0]),0,255).astype(np.uint8); ov=cv2.imread(str(out/f'{vid}-anchors.png'),-1); hit=ov[:,:,3]>0; rgb[hit]=ov[:,:,:3][hit]; pil=Image.fromarray(cv2.cvtColor(rgb,cv2.COLOR_BGR2RGB)); pil.thumbnail((390,310)); x=i%3*400;y=i//3*350; canvas.paste(pil,(x+(400-pil.width)//2,y+25));dr.text((x+9,y+3),vid,fill='white',font=font)
canvas.save(ROOT/'tower-winter-masks.jpg',quality=92)
