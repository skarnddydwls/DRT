import { NextRequest, NextResponse } from "next/server";
import { BACKEND_BASE_URL } from "@/config/backend";
import { allowCenterRequest } from "@/features/tourism/requestOrigin";
export async function POST(request:NextRequest){
 if(!allowCenterRequest(request.headers.get("origin"),request.headers.get("host")??request.nextUrl.host,request.nextUrl.protocol,process.env.CENTER_ALLOWED_ORIGINS))return NextResponse.json({error:"센터 화면에서 요청해주세요."},{status:403});
 try{
  const body=await request.json();const response=await fetch(`${BACKEND_BASE_URL}/selectReplacementVehicleHistoryList.do`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body.filters??body),cache:"no-store"});
  const data=await response.json().catch(()=>null);
  if(!response.ok)return NextResponse.json({error:data?.error||(response.status===404?"백엔드 대차 이력 조회 API가 없습니다. 최신 백엔드를 배포해주세요.":"대차 이력을 조회하지 못했습니다.")},{status:response.status});
  if(!Array.isArray(data))return NextResponse.json({error:"대차 이력 응답 형식이 올바르지 않습니다."},{status:502});
  return NextResponse.json({replacements:data,total:data.length});
 }catch{return NextResponse.json({error:"대차 이력 서버에 연결하지 못했습니다."},{status:502});}
}
