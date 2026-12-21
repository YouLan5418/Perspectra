using System;
using UnityEngine;

namespace Tidewatch
{
    public sealed partial class TidewatchGame
    {
        AudioSource effects, sea;
        AudioClip bell, boot, greeting, whistle, horn, drop;
        int sounded;
        float footAt;
        static AudioClip Tone(string name, float duration, float attack, float decay, params float[] frequencies)
        {
            const int sampleRate = 24000;
            int samples = Mathf.RoundToInt(sampleRate * duration);
            var data = new float[samples];
            for (int i = 0; i < samples; i++)
            {
                float t = (float)i / sampleRate, env = Mathf.Min(1, t / attack) * Mathf.Exp(-t * decay) * Mathf.Clamp01((duration - t) * 9);
                for (int j = 0; j < frequencies.Length; j++)
                {
                    float f = frequencies[j];
                    data[i] += env * Mathf.Sin(2 * Mathf.PI * f * t + Mathf.Sin(t * 14) * .14f) / frequencies.Length;
                }
            }
            var clip = AudioClip.Create(name, samples, 1, sampleRate, false);
            clip.SetData(data, 0);
            return clip;
        }
        void SetupSound()
        {
            effects = gameObject.AddComponent<AudioSource>();
            sea = gameObject.AddComponent<AudioSource>();
            bell = Tone("风铃", 2.6f, .013f, 2.71f, 659, 990, 1327, 1597);
            greeting = Tone("来信", .29f, .024f, 10, 693, 1040);
            boot = Tone("脚步", .107f, .02f, 26, 84, 103, 236, 351);
            whistle = Tone("口哨", .46f, .07f, 2.69f, 1149, 1155, 2299);
            drop = Tone("装卸", .258f, .015f, 14, 123, 175, 271);
            horn = Tone("汽笛", 2.8f, .44f, .751f, 125, 167, 249, 335);
            var rng = new System.Random(39);
            var waves = new float[24000 * 14];
            float low = 0, slower = 0;
            for (int i = 0; i < waves.Length; i++)
            {
                float p = (float)i / waves.Length;
                low = low * .895f + .105f * ((float)rng.NextDouble() * 2 - 1);
                slower = .98f * slower + .02f * low;
                waves[i] = (low + .47f * slower) * (.33f + .15f * Mathf.Cos(18.85f * p) + .11f * Mathf.Cos(31.42f * p)) * Mathf.Min(1, Mathf.Min(p, 1 - p) * 43);
            }
            sea.clip = AudioClip.Create("岸边", waves.Length, 1, 24000, false);
            sea.clip.SetData(waves, 0);
            sea.volume = .23f;
            sea.loop = true;
            sea.Play();
        }
        void OnSounds()
        {
            sea.volume = f.speed == 0 ? .036f : Mathf.Lerp(.13f, .34f, Mathf.Clamp01(-f.Player.z / 13f));
            if (f.Player.moving && f.time >= footAt && f.speed == 1)
            {
                footAt = f.time + .32f;
                effects.PlayOneShot(boot, .185f);
            }
            foreach (var row in f.log)
            {
                if (row.serial <= sounded)
                    continue;
                sounded = row.serial;
                if (row.kind == "ship")
                    effects.PlayOneShot(row.text.StartsWith("晚船") ? horn : bell, .28f);
                if (row.kind == "say" || row.kind == "meet")
                    effects.PlayOneShot(greeting, .21f);
                if (row.kind == "work")
                    effects.PlayOneShot(row.text.Contains("点亮") ? bell : drop, .23f);
                if (row.kind == "signal")
                    effects.PlayOneShot(row.text.Contains("吹哨") ? whistle : bell, .19f);
            }
        }
    }
}
