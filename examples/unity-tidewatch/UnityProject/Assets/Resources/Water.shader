Shader "Tidewatch/Water"
{
    Properties { _Sun ("Daylight", Range(0,1)) = 1 }
    SubShader
    {
        Tags { "RenderType"="Opaque" "Queue"="Geometry" }
        Pass {
            CGPROGRAM
            #pragma vertex vert
            #pragma fragment frag
            #pragma multi_compile_fog
            #include "UnityCG.cginc"
            struct V {float4 pos:SV_POSITION; float3 p:TEXCOORD0; UNITY_FOG_COORDS(1)};
            float _Sun, _HarborTime;
            V vert(appdata_base v){
                V o;
                o.pos=UnityObjectToClipPos(v.vertex);
                o.p=mul(unity_ObjectToWorld,v.vertex).xyz;
                UNITY_TRANSFER_FOG(o,o.pos);
                return o;
            }
            float hash(float2 p){return frac(sin(dot(p,float2(127.1,311.7)))*43758.5453);}
            fixed4 frag(V i):SV_Target{
                float2 p=i.p.xz;
                float t=_HarborTime;
                float2 coast=abs(p-float2(0,.5))-float2(19.3,13.65);
                float d=length(max(coast,0));
                float s=sin(p.x*1.35+p.y*.6+t*.88)+.54*sin(p.y*2.1+t*1.14)+.3*cos(p.x*3.9-t);
                float3 c=lerp(float3(.08,.67,.58),float3(.027,.32,.46),smoothstep(.4,11,d+s*.4));
                c+=.016*floor(s*2);
                float wave=smoothstep(.11,.0,abs(d-1.36-.3*s))+.3*smoothstep(.09,0,abs(d-2.8-.4*s));
                float2 uv=p*float2(.64,3.2);
                uv.x+=.48*sin(floor(uv.y)*1.72)+t*.28;
                float f=hash(floor(uv));
                float shine=step(.76,f)*step(.88,frac(uv.y))*step(abs(frac(uv.x)-.5),.19+.17*sin(t*2+f*80));
                c=lerp(c,float3(.70,1,.94),saturate(wave+shine*.55));
                c*=lerp(float3(.105,.15,.285),float3(1,1,1),_Sun);
                fixed4 col=fixed4(c,1);
                UNITY_APPLY_FOG(i.fogCoord,col);
                return col;
            }
            ENDCG
        }
    }
}
