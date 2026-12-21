Shader "Tidewatch/Blocks"
{
    Properties { _Glow ("Glow", Range(0,2)) = 0 }
    SubShader
    {
        Tags { "RenderType"="Opaque" }
        CGPROGRAM
        #pragma surface surf Lambert vertex:vert addshadow fullforwardshadows
        #pragma target 3.0
        struct Input { float4 color : COLOR; };
        half _Glow;
        void vert(inout appdata_full v, out Input o)
        {
            UNITY_INITIALIZE_OUTPUT(Input,o);
            o.color=v.color;
        }
        void surf(Input IN, inout SurfaceOutput o)
        {
            o.Albedo=IN.color.rgb;
            o.Emission=IN.color.rgb*_Glow;
            o.Alpha=1;
        }
        ENDCG
    }
    Fallback "Diffuse"
}
