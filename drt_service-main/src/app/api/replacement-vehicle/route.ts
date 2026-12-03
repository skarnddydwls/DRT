import { NextRequest, NextResponse } from "next/server";
import { BACKEND_BASE_URL } from "@/config/backend";
import { allowCenterRequest } from "@/features/tourism/requestOrigin";
export async function POST(request:NextRequest){
 if(!allowCenterRequest(request.headers.get("origin"),request.headers.get("host")??request.nextUrl.host,request.nextUrl.protocol,process.env.CENTER_ALLOWED_ORIGINS))return NextResponse.json({success:false,error:"센터 화면에서 요청해주세요."},{status:403});
 try{
  const payload=await request.json();const response=await fetch(`${BACKEND_BASE_URL}/executeReplacementVehicle.do`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload),cache:"no-store"});
  const result=await response.json().catch(()=>null);
  if(!response.ok)return NextResponse.json({success:false,error:result?.error||(response.status===404?"백엔드 대차 등록 API가 없습니다. 최신 백엔드를 배포해주세요.":"대차를 처리하지 못했습니다.")},{status:response.status});
  if(result?.success!==true)return NextResponse.json({success:false,error:result?.error||"대차 처리 결과를 확인하지 못했습니다. 이력을 확인한 뒤 다시 시도해주세요."},{status:502});
  return NextResponse.json(result);
 }catch{return NextResponse.json({success:false,error:"대차 서버에 연결하지 못했습니다. 재시도 전에 대차 이력을 확인해주세요."},{status:502});}
}
