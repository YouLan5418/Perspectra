Shader "Tidewatch/Flat"
{
    Properties { _Color("Tint", Color)=(1,1,1,1) }
    SubShader {
        Tags {"Queue"="Transparent" "RenderType"="Transparent"}
        Blend SrcAlpha OneMinusSrcAlpha
        Cull Off ZWrite Off
        Pass {
            CGPROGRAM
            #pragma vertex vert
            #pragma fragment frag
            #include "UnityCG.cginc"
            fixed4 _Color;
            struct V { float4 pos:SV_POSITION; };
            V vert(appdata_base v){V o;o.pos=UnityObjectToClipPos(v.vertex);return o;}
            fixed4 frag(V i):SV_Target{return _Color;}
            ENDCG
        }
    }
}
