using System.Collections.Generic;
using UnityEngine;
using UnityEngine.Rendering;
using Random = System.Random;

namespace Tidewatch
{
    public sealed class Scenery
    {
        const int Wood = 0x935635, Pine = 0x277166, Cream = 0xffe5bb, Red = 0xdb5341, Gold = 0xffbf43, Navy = 0x30495b;
        readonly Transform island, boat, rotor, beacon, lit, farBoat, flock;
        Transform tower, mill;
        readonly Transform[] goods = new Transform[2], fruit = new Transform[2];
        readonly Transform stock, spare, trail, flag;
        readonly List<Transform> clouds = new List<Transform>();
        readonly List<(Transform transform, Vector3 origin, float roof)> tall = new List<(Transform, Vector3, float)>();
        readonly Light sun, lamp, plaza, dock;
        readonly Material water, beam;
        readonly Layout layout;
        readonly Random dice = new Random(1207);
        float R(float min, float max) => Mathf.Lerp(min, max, (float)dice.NextDouble());
        int Pick(params int[] list) => list[dice.Next(list.Length)];
        static Color C(int c) => Blocks.Tint(c);
        readonly Blocks lights = new Blocks();

        public Scenery(Layout layout, Transform parent)
        {
            this.layout = layout;
            island = Blocks.Pivot("潮灯港", parent, Vector3.zero);
            QualitySettings.shadows = ShadowQuality.All;
            QualitySettings.shadowDistance = 115;
            QualitySettings.shadowResolution = ShadowResolution.VeryHigh;
            QualitySettings.shadowCascades = 4;
            QualitySettings.antiAliasing = 4;
            RenderSettings.ambientMode = AmbientMode.Trilight;
            RenderSettings.fog = true;
            RenderSettings.fogMode = FogMode.Linear;
            RenderSettings.fogStartDistance = 55;
            RenderSettings.fogEndDistance = 131;
            sun = Blocks.Pivot("Sun", island, Vector3.up * 35).gameObject.AddComponent<Light>();
            sun.type = LightType.Directional;
            sun.shadows = LightShadows.Soft;
            sun.shadowStrength = .68f;
            sun.shadowBias = .024f;
            sun.shadowNormalBias = .25f;
            sun.shadowResolution = LightShadowResolution.VeryHigh;
            RenderSettings.sun = sun;
            lamp = LocalLight(new Vector3(12, 8.4f, 8), 16, 0xffb546);
            plaza = LocalLight(new Vector3(0, 4, 0), 11, 0xffbd69);
            dock = LocalLight(new Vector3(5, 3.9f, -13.9f), 11.5f, 0xffcd81);
            water = new Material(Resources.Load<Shader>("Water"));
            var sea = new Blocks();
            sea.Box(0, -.91f, 0, 350, .52f, 350, 0xffffff);
            sea.Bake("潮面", island, water, false);
            Ground();
            var buildings = new Blocks();
            foreach (var b in layout.obstacles)
            {
                switch (b.kind)
                {
                    case "tower":
                        Tower(b);
                        break;
                    case "house":
                    case "tea":
                    case "works":
                        House(b);
                        break;
                    case "pine":
                    case "orange":
                        Tree(b);
                        break;
                    case "stall":
                        Stall(buildings, b);
                        break;
                    case "bench":
                        Bench(buildings, b.x, b.z);
                        break;
                    case "planter":
                        Bed(buildings, b.x, b.z);
                        break;
                    case "crane":
                        Crane(buildings, b.x, b.z);
                        break;
                    case "rocks":
                        Rock(buildings, b.x, 0, b.z, b.w);
                        break;
                    case "bell":
                        Bell(buildings, b.x, b.z);
                        break;
                    case "cart":
                        Cart(buildings, b.x, b.z);
                        break;
                    case "fence":
                        Fence(buildings, b.x, b.z, b.w);
                        break;
                }
            }
            for (int side = -1; side <= 1; side += 2)
            {
                Post(buildings, side * 4.21f, 2.38f);
                Post(buildings, side * 7, -1.35f);
                Post(buildings, 5 + side * 2.18f, -14.3f);
                Post(buildings, side * 2.85f, 9.53f);
            }
            Garland(buildings, -4.2f, 4.2f, 2.38f, 3.25f);
            Garland(buildings, -15.2f, -7.2f, -3.65f, 3.16f);
            buildings.Bake("港口街景", island);
            lights.Bake("窗灯", island, Blocks.Lantern);
            var m = new Blocks();
            for (int j = 0; j < 4; j++)
            {
                float ang = j * 90 + 30;
                float a = ang * Mathf.Deg2Rad;
                m.Box(Mathf.Cos(a) * 1.16f, Mathf.Sin(a) * 1.16f, 0, 2.18f, .13f, .12f, 0x663d2a, 0, ang);
                m.Box(Mathf.Cos(a) * 1.44f, Mathf.Sin(a) * 1.44f, .04f, 1.43f, .47f, .15f, Cream, 0, ang);
                m.Box(Mathf.Cos(a) * 2.04f, Mathf.Sin(a) * 2.04f, -.018f, .18f, .5f, .19f, Red, 0, ang);
            }
            m.Box(0, 0, -.08f, .49f, .49f, .32f, Gold);
            rotor = m.Bake("风轮", island);
            rotor.localPosition = new Vector3(-12, 4.48f, 4.96f);
            m = new Blocks();
            m.Box(0, 0, 0, 1.91f, 1.35f, 1.91f, 0xffdd76);
            lit = m.Bake("航灯", island, Blocks.Lantern);
            lit.localPosition = new Vector3(12, 8.28f, 9.7f);
            beam = Blocks.Flat(0xffcf62, .12f);
            m = new Blocks();
            for (int i = 0; i < 18; i++)
                m.Box(0, 0, i + .6f, .61f + i * .2f, .48f + i * .064f, 1.025f, 0xffffff);
            beacon = m.Bake("灯光", lit, beam, false);
            m = new Blocks();
            m.Box(.47f, 0, 0, .96f, .47f, .06f, Red);
            m.Box(1.03f, 0, 0, .19f, .38f, .06f, Gold);
            flag = m.Bake("港旗", island);
            flag.localPosition = new Vector3(0, 4.42f, 2.25f);
            for (int i = 0; i < 2; i++)
            {
                m = new Blocks();
                Crate(m, 0, 0, 0, true, 1.13f);
                goods[i] = m.Bake("待运香橘", island);
                goods[i].localPosition = new Vector3(3.18f, .09f, -10.94f + i * 1.13f);
                m = new Blocks();
                Crate(m, 0, 0, 0, true, 1);
                fruit[i] = m.Bake("鲜果", island);
                fruit[i].localPosition = new Vector3(-11.77f + i * 1.29f, .88f, -4.03f);
            }
            m = new Blocks();
            Wick(m, 0, 0, 0);
            stock = m.Bake("灯芯匣", island, Blocks.Lantern);
            stock.localPosition = new Vector3(-14.24f, .98f, 5.12f);
            m = new Blocks();
            Wick(m, 0, 0, 0);
            spare = m.Bake("塔上灯芯", island, Blocks.Lantern);
            spare.localPosition = new Vector3(11.22f, .27f, 7.34f);
            boat = Ferry();
            farBoat = Sail();
            m = new Blocks();
            for (int i = 0; i < 10; i++)
                m.Box(-4 - i * .49f, 0, R(-.93f, .93f), R(.45f, 1.3f), .04f, R(.08f, .27f), 0xcaefe7);
            trail = m.Bake("船尾浪", boat, Blocks.Flat(0xcaefe7, .71f), false);
            trail.localPosition = Vector3.up * .09f;
            flock = Birds();
            Horizon();
        }
        Light LocalLight(Vector3 p, float range, int color)
        {
            var l = Blocks.Pivot("暖光", island, p).gameObject.AddComponent<Light>();
            l.type = LightType.Point;
            l.range = range;
            l.color = C(color);
            return l;
        }
        void Ground()
        {
            var land = new Blocks();
            land.Box(0, -.62f, .5f, 39.5f, 1, 27.8f, 0xdbac73);
            land.Box(0, -.21f, .5f, 38.65f, .42f, 27.12f, 0x8cbf6e);
            for (int i = -19; i <= 19; i++)
            {
                land.Box(i, -.4f, 14.13f, 1.02f, .64f, R(.42f, 1.42f), 0xeacb8d);
                land.Box(i, -.47f, -13.28f, 1.02f, .63f, R(.72f, 1.66f), 0xf0cc88);
            }
            for (int i = -13; i <= 14; i++)
            {
                for (int d = -1; d <= 1; d += 2)
                    land.Box(d * 19.48f, -.47f, i, R(.7f, 1.84f), .61f, 1.01f, 0xecc787);
            }
            for (int j = 0; j < 1380; j++)
            {
                float x = R(-18.98f, 18.98f), z = R(-12.85f, 13.93f);
                land.Box(x, .004f + R(0, .002f), z, R(.17f, 1.43f), .009f, R(.11f, .98f), Pick(0x94c474, 0x80b569, 0x97c76a, 0x86b963));
            }
            var walks = new Blocks();
            void Path(float x, float z, float w, float d)
            {
                walks.Box(x, .014f, z, w, .035f, d, 0xe8c996);
                for (int j = 0; j < Mathf.RoundToInt(w * d * 1.4f); j++)
                {
                    float px = x + R(-w, w) * .5f, pz = z + R(-d, d) * .5f;
                    walks.Box(px, .034f + R(0, .003f), pz, R(.15f, .76f), .012f, R(.1f, .42f), Pick(0xdcb989, 0xf5dba8, 0xf1d4a1));
                }
            }
            Path(0, 0, 7.7f, 6);
            Path(.2f, 5, 2.75f, 8.6f);
            Path(0, 4.68f, 26, 2.24f);
            Path(-10.47f, -.75f, 2.34f, 11.35f);
            Path(-4.12f, -5.82f, 16.91f, 2.15f);
            Path(0, -3.76f, 2.45f, 4.08f);
            Path(4.59f, -7.3f, 2.71f, 6.42f);
            Path(8.54f, .09f, 2.18f, 9.58f);
            Path(11.92f, 5.74f, 2.34f, 2.91f);
            Path(10.66f, -1.68f, 4.93f, 1.68f);
            for (int z = -3; z <= 3; z++)
                for (int x = -4; x <= 4; x++)
                {
                    walks.Box(x * .8f + ((z & 1) == 1 ? .18f : 0), .039f, z * .795f, .767f, .024f, .751f, Pick(0xe0c39e, 0xe4c9a7, 0xefd6af, 0xf5dcb9));
                }
            for (int i = 0; i < 16; i++)
            {
                float z = -9.4f - i * .55f;
                walks.Box(5, .01f, z, 4.25f, .11f, .527f, Pick(0xaf7141, 0xba824f, 0xc68d57, 0xbd8454));
                if (i % 3 == 0)
                    for (int d = -1; d <= 1; d += 2)
                    {
                        walks.Box(5 + d * 2.05f, -.325f, z, .3f, 1.51f, .3f, Wood);
                        walks.Box(5 + d * 2.05f, .33f, z, .34f, .15f, .34f, 0xe8cf91);
                    }
            }
            for (int i = 0; i < 36; i++)
            {
                float angle = i * 10f, a = angle * Mathf.Deg2Rad;
                walks.Box(2.54f * Mathf.Sin(a), .054f, 2.54f * Mathf.Cos(a), .36f, .014f, .094f, 0xb88e6d, angle);
            }
            land.Bake("岛", island);
            walks.Bake("步道", island);
            var flowers = new Blocks();
            for (int i = 0; i < 310; i++)
            {
                float x = R(-18.7f, 18.7f), z = R(-12.6f, 13.6f);
                if (Mathf.Abs(x) < 4 || (Mathf.Abs(x) < 13.2f && Mathf.Abs(z - 4.7f) < 1.42f) ||
                    (x > -12.3f && x < 6.5f && Mathf.Abs(z + 5.81f) < 1.4f) || (x > 2.8f && x < 7.4f && z < -6) ||
                    (Mathf.Abs(x + 10.4f) < 1.55f && z > -7) || (Mathf.Abs(x - 8.47f) < 1.6f && z > -6))
                    continue;
                for (int j = -1; j < 2; j++)
                    flowers.Box(x + j * .092f, .08f, z + R(-.06f, .065f), .065f, R(.135f, .32f), .076f, Pick(0x489359, 0x68a84c, 0xa6cb59), 0, j * -17);
                if (i % 3 == 0)
                    flowers.Box(x, .245f, z, .137f, .105f, .151f, Pick(0xffc850, 0xfffcdb, 0xff9577));
            }
            flowers.Bake("草花", island);
        }
        void House(Footprint b)
        {
            bool tea = b.kind == "tea", works = b.kind == "works";
            float w = b.w, d = b.d;
            int roof = tea ? 0x248479 : works ? 0xd15439 : 0x486ba1;
            var m = new Blocks();
            var windows = new Blocks();
            m.Box(0, 1.46f, 0, w, 2.86f, d, tea ? 0xffe0aa : works ? 0xffbd69 : 0xffdfb6);
            m.Box(0, .26f, 0, w + .12f, .47f, d + .1f, 0x9d6848);
            for (int i = -1; i <= 1; i += 2)
            {
                for (int j = -1; j <= 1; j += 2)
                    m.Box(i * (w / 2 - .06f), 1.52f, j * (d / 2 - .05f), .23f, 3, .21f, Wood);
                m.Box(i * w * .291f, 1.51f, -d / 2 - .061f, 1.1f, 1.26f, .12f, 0x663d32);
                m.Box(i * w * .291f, 1.51f, -d / 2 - .14f, .92f, 1.01f, .052f, 0x337587);
                m.Box(i * w * .291f, 1.51f, -d / 2 - .18f, .072f, 1.04f, .041f, Cream);
                m.Box(i * w * .291f, 1.51f, -d / 2 - .18f, .98f, .074f, .041f, Cream);
                m.Box(i * w * .291f, .93f, -d / 2 - .18f, 1.25f, .12f, .37f, Wood);
                m.Box(i * (w / 2 + .01f), 1.52f, 0, .17f, 1.18f, 1.32f, Navy);
                m.Box(i * (w / 2 + .13f), 1.52f, 0, .07f, .98f, .99f, 0x659991);
                m.Box(i * (w / 2 + .17f), 1.52f, 0, .07f, 1.01f, .082f, Cream);
                windows.Box(i * w * .291f, 2.38f, -d / 2 - .15f, .96f, .21f, .11f, 0xffbf5a);
            }
            m.Box(0, 1.16f, -d / 2 - .08f, 1.26f, 2.32f, .18f, Wood);
            m.Box(0, 1.11f, -d / 2 - .191f, 1.027f, 2.13f, .083f, tea ? 0x1e756c : 0x644232);
            m.Box(.33f, 1.04f, -d / 2 - .25f, .11f, .117f, .11f, Gold);
            m.Box(0, .111f, -d / 2 - .34f, 1.51f, .213f, .66f, 0xc59260);
            for (int i = 0; i < 7; i++)
            {
                m.Box(0, 2.98f + i * .282f, 0, w + .77f, .326f, d + .82f - i * (d + .59f) / 7, roof);
                m.Box(0, 2.9f + i * .282f, 0, w + .88f, .12f, d + .94f - i * (d + .59f) / 7, i == 0 ? Wood : roof);
            }
            m.Box(0, 4.897f, 0, w + .94f, .22f, .36f, Cream);
            m.Box(w * .28f, 4.46f, .5f, .62f, 1.79f, .69f, 0x954336);
            m.Box(w * .28f, 5.36f, .5f, .76f, .26f, .84f, 0xc66141);
            for (int i = -4; i <= 4; i++)
            {
                m.Box(i * .387f, 2.67f, -d / 2 - .421f, .392f, .123f, .82f, i % 2 == 0 ? Cream : roof);
                m.Box(i * .387f, 2.504f, -d / 2 - .77f, .38f, .31f, .086f, i % 2 == 0 ? Cream : roof);
            }
            if (works)
            {
                m.Box(-2.24f, .46f, -2.48f, .92f, .94f, .74f, Wood);
                m.Box(-2.24f, .928f, -2.48f, 1.08f, .11f, .85f, 0xde9952);
                m.Box(0, 4.08f, -1.44f, 1.25f, 1.56f, 1.74f, 0xfad290);
            }
            if (tea)
            {
                for (int i = -1; i <= 1; i += 2)
                {
                    m.Box(2.05f * i, .51f, -2.21f, .75f, .97f, .73f, 0x875535);
                    m.Box(2.05f * i, 1, -2.21f, .91f, .11f, .78f, Cream);
                    m.Box(2.05f * i, 1.18f, -2.21f, .25f, .27f, .26f, 0xd34d37);
                }
            }
            var house = m.Bake(b.kind, island);
            windows.Bake("窗灯", house, Blocks.Lantern);
            if (works)
                mill = house;
            house.localPosition = new Vector3(b.x, 0, b.z);
            tall.Add((house, house.localPosition, 5.3f));
        }
        void Tower(Footprint f)
        {
            var m = new Blocks();
            m.Box(0, .25f, 0, 4.72f, .49f, 4.6f, 0x857a76);
            for (int j = 0; j < 8; j++)
            {
                float s = 4.12f - j * .216f;
                m.Box(0, .938f + j * .841f, 0, s, .86f, s, j == 2 || j == 3 || j == 6 ? Red : Cream);
                if (j == 4 || j == 6)
                    m.Box(0, .85f + j * .841f, -s / 2 - .031f, .464f, .725f, .12f, Navy);
                if (j == 3 || j == 5)
                    m.Box(-s / 2 - .05f, 1 + j * .841f, 0, .14f, .67f, .46f, Navy);
            }
            m.Box(0, 1.476f, -2.08f, 1.21f, 2, .15f, Navy);
            m.Box(0, 1.437f, -2.179f, .996f, 1.877f, .082f, 0x337080);
            m.Box(.292f, 1.238f, -2.249f, .14f, .12f, .11f, Gold);
            m.Box(0, 7.325f, 0, 3.72f, .338f, 3.72f, Navy);
            m.Box(0, 8.266f, 0, 1.83f, 1.62f, 1.83f, 0x356e79);
            for (int s = -1; s <= 1; s += 2)
            {
                m.Box(1.762f * s, 8.02f, 0, .066f, .083f, 3.53f, Navy);
                m.Box(0, 8.02f, 1.762f * s, 3.53f, .083f, .066f, Navy);
                for (int j = -1; j <= 1; j++)
                {
                    m.Box(1.76f * s, 7.72f, 1.72f * j, .082f, .62f, .081f, Navy);
                    m.Box(1.72f * j, 7.72f, 1.76f * s, .082f, .62f, .081f, Navy);
                    m.Box(s, 8.248f, j, .118f, 1.6f, .113f, Navy);
                    m.Box(j, 8.248f, s, .118f, 1.6f, .113f, Navy);
                }
            }
            for (int i = 0; i < 4; i++)
                m.Box(0, 9.07f + .289f * i, 0, 3.29f - .75f * i, .327f, 3.29f - .75f * i, Red);
            m.Box(0, 10.41f, 0, .15f, .88f, .15f, Navy);
            m.Box(0, 10.93f, 0, .31f, .28f, .31f, Gold);
            var t = m.Bake("海岬灯塔", island);
            t.localPosition = new Vector3(f.x, 0, f.z);
            tower = t;
            tall.Add((t, t.localPosition, 10.7f));
        }
        void Tree(Footprint b)
        {
            bool fruitTree = b.kind == "orange";
            float h = fruitTree ? 2.6f : R(2.99f, 5.1f);
            int green = Pick(0x267e60, 0x37855e, 0x36796a, 0x3d925f);
            var m = new Blocks();
            m.Box(0, h * .25f, 0, .49f, h * .5f, .49f, Wood);
            if (fruitTree)
            {
                m.Box(0, 1.938f, 0, 2.21f, 1.34f, 2.06f, 0x4c9045);
                m.Box(0, 2.671f, 0, 1.43f, .7f, 1.58f, 0x79ab43);
                for (int j = 0; j < 9; j++)
                {
                    float x = R(-.876f, .88f), y = R(1.39f, 2.46f);
                    m.Box(x, y, j % 2 == 0 ? -1.04f : 1.04f, .26f, .287f, .29f, 0xff8c1e);
                    m.Box(j % 2 == 0 ? 1.088f : -1.088f, y, x, .257f, .269f, .26f, 0xffad28);
                }
            }
            else
            {
                for (int j = 0; j < 4; j++)
                {
                    float size = h * (.548f - j * .104f);
                    m.Box(0, h * (.45f + j * .172f), 0, size, h * .211f, size, j == 3 ? 0x62a457 : green, j * 7);
                }
            }
            Transform tree = m.Bake(b.kind, island);
            tree.localPosition = new Vector3(b.x, 0, b.z);
            tall.Add((tree, tree.localPosition, h));
        }
        void Horizon()
        {
            var m = new Blocks();
            for (int i = 0; i < 27; i++)
            {
                float a = Mathf.PI * 2 * i / 27, dist = R(48, 82);
                float x = Mathf.Sin(a) * dist, z = Mathf.Cos(a) * dist;
                float h = R(1.27f, 9.62f);
                for (int j = -2; j <= 2; j++)
                {
                    float height = h * (1 - .21f * Mathf.Abs(j)) * R(.72f, 1.04f);
                    float sx = x + j * 3, sz = z + j * 1.3f;
                    m.Box(sx, height / 2 - 1, sz, 6, height, 6, 0x74858a, 24);
                    m.Box(sx, height - .77f, sz, 5.99f, .6f, 5.95f, 0x7eb68a, 24);
                }
            }
            for (int i = 0; i < 36; i++)
            {
                float a = R(0, Mathf.PI * 2), x = R(27, 42) * Mathf.Sin(a), z = R(25, 39) * Mathf.Cos(a);
                if (Mathf.Abs(z + 20) < 3)
                    continue;
                Rock(m, x, -.82f, z, R(1, 3.25f));
            }
            m.Bake("群岛", island);
            for (int j = 0; j < 8; j++)
            {
                var cloud = new Blocks();
                for (int i = 0; i < 6; i++)
                    cloud.Box(R(-4, 4), R(-.27f, .85f), R(-2, 2), R(3, 6), R(1.22f, 2.47f), R(2, 5), 0xfff9e8);
                var t = cloud.Bake("Cloud", island, null, false);
                t.localPosition = new Vector3(R(-40, 40), R(6, 13), R(36, 54));
                clouds.Add(t);
            }
        }
        void Rock(Blocks m, float x, float y, float z, float w)
        {
            m.Box(x, y + w * .2f, z, w, w * .48f, w * .92f, 0x838d8a, 16);
            m.Box(x + .13f * w, y + w * .5f, z + .15f * w, w * .65f, w * .39f, w * .62f, 0xa4aaa0, 9);
        }
        static void Cart(Blocks m, float x, float z)
        {
            Crate(m, x, .28f, z, false, 1.58f);
            for (int i = -1; i <= 1; i += 2)
                m.Box(x + i * .847f, .376f, z, .21f, .735f, .741f, 0x4b3b34);
            m.Box(x + 1.23f, .413f, z, 1.3f, .128f, .147f, Wood);
        }
        static void Fence(Blocks m, float x, float z, float w)
        {
            for (int i = -1; i <= 1; i++)
                m.Box(x + i * w * .45f, .46f, z, .16f, .92f, .17f, Cream);
            for (int i = 0; i < 2; i++)
                m.Box(x, .26f + i * .416f, z, w, .15f, .13f, 0xd79053);
        }
        static void Bed(Blocks m, float x, float z)
        {
            m.Box(x, .22f, z, 2.7f, .43f, .95f, Wood);
            m.Box(x, .45f, z, 2.85f, .16f, 1, 0xd68c51);
            for (int j = 0; j < 9; j++)
            {
                float a = x + (j - 4) * .299f;
                m.Box(a, .613f, z, .38f, .37f, .81f, j % 2 == 0 ? 0x5da353 : 0x438b52);
                m.Box(a, .846f, z + (j % 3 - 1) * .19f, .16f, .19f, .19f, j % 2 == 0 ? 0xffae32 : 0xff7869);
            }
        }
        static void Bench(Blocks m, float x, float z)
        {
            for (int i = -1; i <= 1; i += 2)
                m.Box(x + 1.19f * i, .377f, z, .13f, .76f, .677f, Navy);
            m.Box(x, .568f, z, 2.81f, .185f, .86f, 0xc88240);
            m.Box(x, 1.05f, z + .377f, 2.82f, .44f, .14f, Wood);
        }
        void Post(Blocks m, float x, float z)
        {
            m.Box(x, 1.39f, z, .132f, 2.78f, .136f, Wood);
            m.Box(x, .227f, z, .297f, .44f, .29f, Navy);
            m.Box(x, 2.88f, z, .487f, .146f, .487f, Navy);
            lights.Box(x, 3.153f, z, .374f, .443f, .382f, 0xffd564);
            m.Box(x, 3.41f, z, .55f, .134f, .55f, Navy);
            m.Box(x, 3.545f, z, .289f, .163f, .289f, Navy);
        }
        static void Bell(Blocks m, float x, float z)
        {
            m.Box(x, .26f, z, 1.91f, .5f, 1.59f, 0xb59474);
            for (int i = -1; i <= 1; i += 2)
                m.Box(x + .692f * i, 1.65f, z, .176f, 2.78f, .217f, Wood);
            m.Box(x, 3, z, 1.92f, .213f, .3f, Wood);
            m.Box(x, 3.19f, z, 2.23f, .267f, .994f, 0x24836e);
            m.Box(x, 3.383f, z, 1.815f, .19f, .72f, 0x37a48c);
            m.Box(x, 4.02f, z, .095f, 1.39f, .098f, Navy);
            m.Box(x, 2.554f, z, .14f, .78f, .14f, Navy);
            m.Box(x, 2.156f, z, .643f, .62f, .631f, Gold);
            m.Box(x, 1.818f, z, .922f, .12f, .917f, 0xe08229);
            m.Box(x, 1.59f, z, .19f, .35f, .19f, Wood);
            m.Box(x, 1.06f, z, .153f, .826f, .15f, Red);
        }
        static void Garland(Blocks b, float left, float right, float z, float y)
        {
            int[] palette = { Red, Cream, 0x198879, Gold, 0x4a99aa };
            for (int i = 0; i < 17; i++)
            {
                float a = i / 16f, h = y - .478f * Mathf.Sin(a * Mathf.PI), x = Mathf.Lerp(left, right, a);
                b.Box(x, h, z, (right - left) / 16 + .025f, .037f, .035f, 0x745540);
                if (i % 2 == 1)
                {
                    b.Box(x, h - .136f, z, .304f, .326f, .03f, palette[i % 5]);
                    b.Box(x, h - .33f, z, .185f, .091f, .03f, palette[i % 5]);
                }
            }
        }
        static void Stall(Blocks m, Footprint f)
        {
            float x = f.x, z = f.z;
            m.Box(x, .45f, z, 3.537f, .85f, 1.338f, Wood);
            for (int i = -1; i <= 1; i += 2)
                m.Box(x + i * 1.564f, 1.74f, z + .24f, .159f, 2.5f, .165f, Wood);
            for (int i = -4; i <= 4; i++)
            {
                int c = i % 2 == 0 ? 0xf1713e : 0xffe6a4;
                m.Box(x + i * .464f, 2.983f, z, .465f, .196f, 1.928f, c);
                m.Box(x + i * .464f, 2.78f, z - .908f, .444f, .31f, .142f, c);
            }
        }
        static void Crane(Blocks m, float x, float z)
        {
            m.Box(x, 2, z, .31f, 4, .31f, Wood);
            m.Box(x, 3.966f, z - 1.36f, .28f, .321f, 3.19f, 0xa26533);
            m.Box(x, 2.802f, z - 2.718f, .055f, 2.17f, .06f, Navy);
            m.Box(x, 1.78f, z - 2.718f, .23f, .248f, .28f, Gold);
            Crate(m, x, .08f, z + .74f, false, 1.05f);
        }
        public static void Crate(Blocks m, float x, float y, float z, bool full, float scale)
        {
            m.Box(x, y + .259f * scale, z, .911f * scale, .49f * scale, .701f * scale, 0xa75b2a);
            for (int i = 0; i < 3; i++)
                m.Box(x, y + (.087f + .165f * i) * scale, z, .951f * scale, .115f * scale, .749f * scale, 0xe29849);
            for (int i = -1; i <= 1; i += 2)
                m.Box(x + i * .389f * scale, y + .259f * scale, z, .092f * scale, .543f * scale, .8f * scale, 0xffc872);
            if (full)
                for (int i = -1; i <= 1; i++)
                    for (int j = -1; j <= 1; j += 2)
                        m.Box(x + i * .279f * scale, y + .534f * scale, z + j * .147f * scale, .236f * scale, .211f * scale, .262f * scale, i == 0 ? 0xff921d : 0xffb921);
        }
        public static void Wick(Blocks m, float x, float y, float z)
        {
            m.Box(x, y + .317f, z, .528f, .514f, .462f, 0xffb82e);
            m.Box(x, y + .06f, z, .62f, .125f, .52f, Navy);
            m.Box(x, y + .594f, z, .61f, .128f, .51f, Navy);
            m.Box(x, y + .707f, z, .237f, .137f, .129f, Wood);
            m.Box(x, y + .3f, z, .165f, .5f, .49f, 0xffeb7d);
        }
        Transform Ferry()
        {
            var m = new Blocks();
            m.Box(0, .307f, 0, 7.61f, .789f, 2.61f, Navy);
            m.Box(0, .794f, 0, 7.839f, .296f, 2.844f, Red);
            m.Box(0, .969f, 0, 7.74f, .183f, 2.87f, Cream);
            m.Box(.57f, 1.825f, 0, 3.68f, 1.639f, 2.173f, Cream);
            m.Box(.57f, 2.069f, 0, 3.73f, .597f, 2.209f, 0x386178);
            m.Box(.57f, 2.681f, 0, 4.11f, .262f, 2.64f, 0x438678);
            m.Box(-.34f, 3.314f, 0, .693f, 1.18f, .83f, Red);
            m.Box(-.34f, 3.91f, 0, .779f, .347f, .91f, Navy);
            m.Box(1.62f, 3.94f, 0, .101f, 2.66f, .137f, Wood);
            m.Box(1.145f, 4.983f, 0, .916f, .486f, .11f, Gold);
            for (int i = -1; i <= 2; i++)
                m.Box(i * .799f, 2, 0, .127f, .76f, 2.224f, Cream);
            Crate(m, -2.659f, 1.07f, .381f, false, 1.391f);
            Crate(m, -2.66f, 1.07f, -.716f, false, 1.073f);
            return m.Bake("晚船", island);
        }
        Transform Sail()
        {
            var m = new Blocks();
            m.Box(0, .157f, 0, 3.92f, .54f, 1.21f, Red);
            m.Box(0, .54f, 0, 3.983f, .23f, 1.295f, Cream);
            m.Box(0, 2.569f, 0, .123f, 4.82f, .131f, Wood);
            for (int i = 0; i < 6; i++)
            {
                float w = 1.753f - i * .268f;
                m.Box(-w * .5f - .081f, 1.135f + i * .625f, 0, w, .624f, .181f, Cream);
                if (i < 4)
                    m.Box(w * .405f + .09f, 1.09f + i * .63f, 0, w * .801f, .628f, .186f, i == 1 ? Gold : Cream);
            }
            return m.Bake("帆", island);
        }
        Transform Birds()
        {
            var m = new Blocks();
            for (int i = 0; i < 5; i++)
            {
                float x = R(-4, 4), y = R(-1, 1), z = R(-2, 2);
                for (int d = -1; d <= 1; d += 2)
                    m.Box(x + .246f * d, y, z, .57f, .085f, .15f, 0xfff9e9, 0, 19 * d);
            }
            return m.Bake("海鸥", island);
        }
        public void Cutaway(Vector3 eye, Vector3 player, float dt)
        {
            Vector3 ray = eye - player;
            ray.y = 0;
            float length = ray.magnitude;
            ray.Normalize();
            foreach (var entry in tall)
            {
                Vector3 relative = entry.origin - player;
                float along = Vector3.Dot(relative, ray);
                float radius = entry.roof > 5 ? 3.1f : 1.4f;
                float heightAt = player.y + Mathf.Max(0, along - radius) * (eye.y - player.y) / Mathf.Max(.01f, length);
                bool blocking = along > .32f && along < length && heightAt < entry.roof + .3f &&
                    Mathf.Abs(relative.x * ray.z - relative.z * ray.x) < radius + .32f;
                var size = entry.transform.localScale;
                size.y = Mathf.MoveTowards(size.y, blocking ? .08f : 1f, dt * 5);
                entry.transform.localScale = size;
            }
            lit.localScale = Vector3.one * (tower.localScale.y < .99f ? 0 : 1);
            rotor.gameObject.SetActive(mill.localScale.y >= .99f);
        }
        public void Update(Frame f, Camera camera, float t)
        {
            float day = f.tide / layout.dayLength;
            float dark = Mathf.SmoothStep(0, 1, Mathf.InverseLerp(.48f, .76f, day)) * (1 - Mathf.SmoothStep(0, 1, Mathf.InverseLerp(.933f, 1, day)));
            float twilight = Mathf.Clamp01(1 - Mathf.Abs(day - .619f) * 7.2f);
            sun.transform.rotation = Quaternion.Euler(49 - 21 * twilight, -32 + day * 92, 0);
            sun.color = Color.Lerp(C(0xfff4df), C(0xffb46a), twilight);
            sun.intensity = Mathf.Lerp(.85f, .36f, dark);
            RenderSettings.ambientSkyColor = Color.Lerp(C(0xb0c6dd), C(0x748bc1), dark);
            RenderSettings.ambientEquatorColor = Color.Lerp(C(0x9bb2b8), C(0x566b9a), dark);
            RenderSettings.ambientGroundColor = Color.Lerp(C(0x967f6b), C(0x5c5277), dark);
            RenderSettings.fogColor = Color.Lerp(Color.Lerp(C(0xb3e6ed), C(0xffc490), twilight), C(0x425685), dark);
            camera.backgroundColor = RenderSettings.fogColor;
            Shader.SetGlobalFloat("_HarborTime", t);
            water.SetFloat("_Sun", 1 - .9f * dark);
            Blocks.Lantern.SetFloat("_Glow", .17f + dark * 1.635f);
            lamp.intensity = f.lit ? 1.65f + dark * 3.2f : 0;
            plaza.intensity = dark * 4.8f;
            dock.intensity = dark * 3.8f;
            beam.color = Blocks.Tint(0xffeb9e, .045f + .18f * dark);
            lit.gameObject.SetActive(f.lit);
            beacon.localRotation = Quaternion.Euler(12, t * 38, 0);
            rotor.localRotation = Quaternion.Euler(0, 0, t * 24f);
            flag.localRotation = Quaternion.Euler(0, Mathf.Sin(t * 3.6f) * 16, 0);
            stock.gameObject.SetActive(f.wick);
            spare.gameObject.SetActive(f.wickAtTower && !f.lit);
            for (int i = 0; i < 2; i++)
            {
                goods[i].gameObject.SetActive(f.cargo > i && !f.docked);
                fruit[i].gameObject.SetActive(f.fruit > i);
            }
            float arrival = Mathf.SmoothStep(0, 1, Mathf.InverseLerp(layout.sailing - 22, layout.sailing, f.tide));
            float leave = Mathf.SmoothStep(0, 1, Mathf.InverseLerp(layout.dockedUntil, layout.dayLength, f.tide));
            float abort = Mathf.SmoothStep(0, 1, Mathf.InverseLerp(layout.sailing, layout.sailing + 20, f.tide));
            bool bypass = f.tide >= layout.sailing && !f.docked;
            float x = Mathf.Lerp(-53, 5, arrival) + (bypass ? abort : leave) * 54;
            float enter = Mathf.SmoothStep(0, 1, Mathf.InverseLerp(layout.sailing, layout.sailing + 5, f.tide));
            float z = -24 + (bypass ? -3 * abort : 4.1f * enter * (1 - leave));
            boat.localPosition = new Vector3(x, -.58f + .077f * Mathf.Sin(t * 1.75f), z);
            boat.localRotation = Quaternion.Euler(0, 0, 1.93f * Mathf.Sin(t * 1.78f));
            trail.gameObject.SetActive(leave > 0 || arrival < 1 || bypass);
            farBoat.localPosition = new Vector3(Mathf.PingPong(t * .74f + 32, 78) - 39, -.542f + .105f * Mathf.Sin(t), 23.5f);
            flock.localPosition = new Vector3(22 * Mathf.Cos(t / 9), 7.71f + .7f * Mathf.Cos(t * .47f), 18 * Mathf.Sin(t / 9));
            flock.localRotation = Quaternion.Euler(0, 180 - t * 6.37f, 0);
            for (int i = 0; i < clouds.Count; i++)
            {
                var c = clouds[i];
                var p = c.localPosition;
                p.x = Mathf.Repeat(19 * i + t * .32f, 111) - 55;
                c.localPosition = p;
            }
        }
    }
}
