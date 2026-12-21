using System.Collections.Generic;
using UnityEngine;
using UnityEngine.Rendering;

namespace Tidewatch
{
    // Bake the small boxes of each rigid object into one vertex-coloured mesh.
    // Moving parts get their own pivot, materials are shared across the island.
    public sealed class Blocks
    {
        readonly List<Vector3> vertices = new List<Vector3>();
        readonly List<Vector3> normals = new List<Vector3>();
        readonly List<int> faces = new List<int>();
        readonly List<Color> colors = new List<Color>();
        static Material paint, lantern;
        public static Material Paint => paint != null ? paint : paint = new Material(Resources.Load<Shader>("Blocks"));
        public static Material Lantern => lantern != null ? lantern : lantern = new Material(Resources.Load<Shader>("Blocks"));
        public static Material Flat(int hex, float alpha)
        {
            var mat = new Material(Resources.Load<Shader>("Flat"));
            mat.color = Tint(hex, alpha);
            return mat;
        }
        public static Color Tint(int hex, float alpha = 1)
        {
            return new Color(((hex >> 16) & 255) / 255f, ((hex >> 8) & 255) / 255f, (hex & 255) / 255f, alpha);
        }
        void Quad(Vector3 a, Vector3 b, Vector3 c, Vector3 d, Color color)
        {
            Vector3 normal = Vector3.Cross(b - a, c - a).normalized;
            int i = vertices.Count;
            vertices.Add(a);
            vertices.Add(b);
            vertices.Add(c);
            vertices.Add(d);
            for (int j = 0; j < 4; j++)
            {
                normals.Add(normal);
                colors.Add(color);
            }
            faces.Add(i);
            faces.Add(i + 1);
            faces.Add(i + 2);
            faces.Add(i);
            faces.Add(i + 2);
            faces.Add(i + 3);
        }
        void Side(Vector3 p, Vector3 u, Vector3 v, Color color)
        {
            Quad(p - u - v, p + u - v, p + u + v, p - u + v, color);
        }
        public void Box(float x, float y, float z, float w, float h, float d, int hex, float angle = 0, float tilt = 0)
        {
            var r = Quaternion.Euler(0, angle, tilt);
            var p = new Vector3(x, y, z);
            Vector3 i = r * Vector3.right * w * .5f, j = r * Vector3.up * h * .5f, k = r * Vector3.forward * d * .5f;
            Color color = Tint(hex).linear;
            Side(p + i, j, k, color);
            Side(p - i, k, j, color);
            Side(p + j, k, i, color);
            Side(p - j, i, k, color * .83f);
            Side(p + k, i, j, color);
            Side(p - k, j, i, color);
        }
        public void Ring(float x, float y, float z, float radius, float width, int hex, int n = 48)
        {
            var c = Tint(hex).linear;
            var p = new Vector3(x, y, z);
            for (int j = 0; j < n; j++)
            {
                float a = 2 * Mathf.PI * j / n, b = 2 * Mathf.PI * (j + 1) / n;
                var i = new Vector3(Mathf.Cos(a), 0, Mathf.Sin(a));
                var k = new Vector3(Mathf.Cos(b), 0, Mathf.Sin(b));
                float inner = Mathf.Max(.0001f, radius - width);
                Quad(p + i * inner, p + k * inner, p + k * radius, p + i * radius, c);
            }
        }
        public Transform Bake(string name, Transform parent = null, Material material = null, bool shadows = true)
        {
            var go = new GameObject(name);
            go.transform.SetParent(parent, false);
            var mesh = new Mesh { name = name };
            if (vertices.Count > 65535)
                mesh.indexFormat = IndexFormat.UInt32;
            mesh.SetVertices(vertices);
            mesh.SetNormals(normals);
            mesh.SetColors(colors);
            mesh.SetTriangles(faces, 0);
            go.AddComponent<MeshFilter>().sharedMesh = mesh;
            var render = go.AddComponent<MeshRenderer>();
            render.sharedMaterial = material ?? Paint;
            if (!shadows)
            {
                render.shadowCastingMode = ShadowCastingMode.Off;
                render.receiveShadows = false;
            }
            return go.transform;
        }
        public static Transform Loop(Transform parent, int color, float r, float w, float alpha = 1)
        {
            var b = new Blocks();
            b.Ring(0, 0, 0, r, w, 0xffffff);
            return b.Bake("Marker", parent, Flat(color, alpha), false);
        }
        public static Transform Pivot(string name, Transform parent, Vector3 p)
        {
            Transform t = new GameObject(name).transform;
            t.SetParent(parent, false);
            t.localPosition = p;
            return t;
        }
    }

    public sealed class Walker
    {
        public readonly Transform root;
        readonly Transform coat, head, hold, leftLeg, rightLeg, leftArm, rightArm, box, cell;
        float phase, walk;
        public static int Accent(string id) => id == "player" ? 0x56dbd0 : id == "lin" ? 0xfb7857 : id == "mai" ? 0xffc352 : 0x86bcf2;

        public Walker(Person p, Transform parent)
        {
            root = Blocks.Pivot(p.name, parent, p.Point);
            root.rotation = Quaternion.Euler(0, p.yaw, 0);
            Transform blob = Blocks.Loop(root, 0x392e37, .51f, .51f, .21f);
            blob.localPosition = Vector3.up * .075f;
            coat = Blocks.Pivot("Body", root, Vector3.zero);
            bool player = p.id == "player", gardener = p.id == "mai", keeper = p.id == "lin";
            int hair = player ? 0x27364a : gardener ? 0x874326 : keeper ? 0x482734 : 0x4a3230;
            int cloth = player ? 0x159f97 : gardener ? 0xeb922e : keeper ? 0xdb513e : 0x426fbd;
            int skin = keeper ? 0xe3a074 : 0xffca9b;
            int skirt = player ? 0x263b4e : gardener ? 0x48736a : 0x334565;
            int white = 0xfff0d2;
            var b = new Blocks();
            b.Box(0, .78f, 0, .61f, .61f, .39f, cloth);
            b.Box(0, .5f, 0, .625f, .13f, .4f, skirt);
            b.Box(0, 1.08f, 0, .59f, .12f, .43f, player ? 0xffba44 : white);
            b.Box(-.11f, .94f, .214f, .125f, .25f, .04f, player ? 0xffba44 : white);
            if (player)
            {
                b.Box(0, .78f, -.27f, .46f, .5f, .22f, 0x9a4f32);
                b.Box(0, .91f, -.3f, .5f, .16f, .235f, 0xd8733d);
                b.Box(0, .81f, -.425f, .1f, .105f, .035f, 0xf6c159);
                for (int i = -1; i <= 1; i += 2)
                    b.Box(i * .23f, .86f, 0, .074f, .47f, .41f, 0x935133);
            }
            else if (gardener)
            {
                b.Box(0, .68f, .212f, .49f, .38f, .04f, 0xffdc94);
                b.Box(0, .62f, .239f, .28f, .15f, .04f, 0xbf5a3b);
            }
            else
            {
                b.Box(0, .76f, -.21f, .12f, .6f, .06f, 0x743e2b, 0, 36);
                b.Box(.23f, .62f, -.21f, .33f, .31f, .19f, 0xab613a);
                b.Box(.17f, .91f, .206f, .115f, .095f, .04f, 0xffcc56);
            }
            b.Bake("Jacket", coat);
            head = Blocks.Pivot("Head", coat, new Vector3(0, 1.37f, 0));
            b = new Blocks();
            b.Box(0, 0, .01f, .73f, .59f, .63f, skin);
            b.Box(0, .26f, -.02f, .82f, .24f, .754f, hair);
            b.Box(0, .029f, -.245f, .806f, .48f, .27f, hair);
            b.Box(-.19f, .149f, .318f, .34f, .14f, .08f, hair);
            b.Box(.263f, .14f, .306f, .125f, .16f, .09f, hair);
            for (int i = -1; i <= 1; i += 2)
            {
                b.Box(i * .175f, -.035f, .333f, .063f, .103f, .028f, 0x252635);
                b.Box(i * .244f, -.123f, .336f, .093f, .046f, .018f, 0xe38c72);
                b.Box(i * .362f, .055f, .056f, .097f, .275f, .362f, hair);
            }
            b.Box(0, -.17f, .337f, .085f, .026f, .018f, 0x974d42);
            if (gardener)
            {
                b.Box(0, .33f, 0, 1.08f, .092f, 1.02f, 0xf7c364);
                b.Box(0, .467f, 0, .71f, .225f, .692f, 0xffd575);
                b.Box(0, .406f, 0, .73f, .081f, .707f, 0xc65c33);
                b.Box(.295f, .46f, .351f, .162f, .166f, .066f, white);
                b.Box(.296f, .461f, .399f, .069f, .072f, .034f, 0xff9b18);
                b.Box(0, -.159f, -.433f, .276f, .548f, .236f, hair);
            }
            else if (keeper)
            {
                b.Box(0, .326f, 0, .87f, .147f, .84f, 0xb4322d);
                b.Box(0, .452f, -.044f, .752f, .177f, .701f, cloth);
                b.Box(0, .603f, -.071f, .194f, .165f, .192f, white);
                b.Box(0, -.197f, -.337f, .723f, .324f, .229f, hair);
            }
            else if (player)
            {
                b.Box(.25f, .36f, -.085f, .322f, .132f, .315f, hair);
                b.Box(-.176f, .386f, .105f, .465f, .158f, .358f, hair);
                b.Box(.04f, .474f, .06f, .127f, .179f, .14f, hair, 0, -26);
            }
            else
            {
                b.Box(0, .398f, 0, .892f, .21f, .81f, white);
                b.Box(0, .286f, .04f, .824f, .088f, .823f, 0x203554);
                b.Box(0, .26f, .419f, .7f, .08f, .241f, 0x203554);
                b.Box(0, .38f, .413f, .14f, .14f, .041f, 0xf8b334);
            }
            b.Bake("Face", head);
            Transform Leg(float x)
            {
                var m = new Blocks();
                m.Box(0, -.169f, 0, .225f, .34f, .276f, skirt);
                m.Box(0, -.362f, .036f, .241f, .175f, .355f, 0x4b3736);
                m.Box(0, -.439f, .036f, .244f, .048f, .36f, white);
                var t = m.Bake("Boot", coat);
                t.localPosition = new Vector3(x, .49f, 0);
                return t;
            }
            Transform Arm(float x)
            {
                var m = new Blocks();
                m.Box(0, -.185f, 0, .186f, .4f, .267f, cloth);
                m.Box(0, -.37f, 0, .19f, .092f, .269f, white);
                m.Box(0, -.485f, .012f, .16f, .15f, .218f, skin);
                var t = m.Bake("Hand", coat);
                t.localPosition = new Vector3(x, 1.019f, 0);
                return t;
            }
            leftLeg = Leg(-.162f);
            rightLeg = Leg(.162f);
            leftArm = Arm(-.401f);
            rightArm = Arm(.401f);
            hold = Blocks.Pivot("Carry", coat, new Vector3(0, .84f, .528f));
            b = new Blocks();
            Scenery.Crate(b, 0, -.23f, 0, true, .83f);
            box = b.Bake("Oranges", hold);
            b = new Blocks();
            Scenery.Wick(b, 0, -.272f, 0);
            cell = b.Bake("Lantern", hold, Blocks.Lantern);
        }
        public void Animate(Person p, float dt, float time, float rate)
        {
            float slide = 1 - Mathf.Exp(-dt * 20f);
            root.position = Vector3.Lerp(root.position, p.Point, slide);
            root.rotation = Quaternion.Slerp(root.rotation, Quaternion.Euler(0, p.yaw, 0), 1 - Mathf.Exp(-dt * 13));
            bool carrying = !string.IsNullOrEmpty(p.item);
            box.gameObject.SetActive(p.item == "香橘筐");
            cell.gameObject.SetActive(p.item == "灯芯匣");
            walk = Mathf.MoveTowards(walk, p.moving ? 1 : 0, dt * 9);
            phase += dt * rate * (p.id == "player" ? 12f : 9.5f);
            float swing = Mathf.Sin(phase) * walk, work = p.working ? .5f + .5f * Mathf.Sin(time * 5) : 0;
            coat.localPosition = new Vector3(0, .045f + .052f * Mathf.Abs(swing) + .016f * Mathf.Sin(3 * time), 0);
            head.localRotation = Quaternion.Euler(work * 14f, (!p.moving && !p.working ? 8 : 2) * Mathf.Sin(1.72f * time), swing * 2);
            leftLeg.localRotation = Quaternion.Euler(swing * 34, 0, 0);
            rightLeg.localRotation = Quaternion.Euler(-swing * 34, 0, 0);
            leftArm.localRotation = Quaternion.Euler(carrying ? -70 : -swing * 26 - work * 42, 0, -5);
            rightArm.localRotation = Quaternion.Euler(carrying ? -70 : swing * 26 - work * 62, 0, 5);
        }
    }
}
