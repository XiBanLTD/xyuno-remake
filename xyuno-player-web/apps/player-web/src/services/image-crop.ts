import { shallowRef } from 'vue';

export const cropRequest = shallowRef<{file:File;aspect:number;resolve:(file:File)=>void;reject:(error:Error)=>void}>();
export function cropImage(file:File,{aspect=1}:{aspect?:number}={}) {
  cropRequest.value?.reject(new Error('已取消上一次裁剪。'));
  return new Promise<File>((resolve,reject)=>{cropRequest.value={file,aspect,resolve,reject};});
}
export function cancelImageCrop(){cropRequest.value?.reject(new Error('已取消裁剪，原图未修改。'));cropRequest.value=undefined;}
