// Compile beside the unmodified CarrierDevice.cs. Only the transport and view are synthetic.
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace Perspectra.Carrier
{
    public sealed partial class CarrierClient
    {
        object socket => null;
        int generation => 1;
        double Now => 0;
        bool IsOnline => true;
        string ActivityId = "A";
        static readonly Encoding Utf8 = Encoding.UTF8;
        static string NewId() => Guid.NewGuid().ToString("N");
        static bool Key(string value) => !string.IsNullOrWhiteSpace(value);
        readonly HashSet<string> permissions = new HashSet<string> { "capabilities" };
        readonly List<JObject> sent = new List<JObject>();
        void PumpInputRecovery(double now) { }
        bool Send(JObject frame) { sent.Add(frame); return true; }

        JObject Exercise(string mode)
        {
            int attempts = 0;
            RegisterHandler("mirror", "1", "align", true, call => {
                attempts++;
                return mode == "unknown" ? null : new JObject { ["outcome"] = "applied" };
            });
            BindDevices(new JArray(new JObject {
                ["id"]="mirror", ["version"]="1", ["deviceScope"]="scope", ["registered"]=true, ["online"]=true
            }));
            var binding = Bound("mirror","1");
            var invoke = binding.Frame("capability.invoke","request");
            invoke["actionId"]="original"; invoke["method"]="align";
            invoke["arguments"]=new JObject { ["activityId"]="A" };
            AcceptDevice(invoke);
            if (mode=="before" || mode=="denied") { ActivityId=null; ClearMenus(); }
            Pump();
            var check = sent.FirstOrDefault(x => (string)x["type"]=="capability.queued_check");
            if (mode=="during" || mode=="returned") { ActivityId="B"; ClearMenus(); }
            if (mode=="returned") { ActivityId="A"; ClearMenus(); }
            if (check!=null) {
                var reply = binding.Frame("capability.queued_result", (string)check["id"]);
                reply["queued"]=mode!="denied";
                AcceptDevice(reply);
                AcceptDevice(reply);
            }
            Pump();
            ActivityId=null; ClearMenus();
            ReplayReceipts("mirror","1");
            Pump();
            return new JObject {
                ["reservation"]=sent[0]["completion"], ["checked"]=check?["activityId"],
                ["attempts"]=attempts, ["receipts"]=new JArray(sent.Where(x => x["receipt"]!=null).Select(x => x["receipt"]))
            };
        }

        JArray Menus(bool readView)
        {
            AdvertiseCapability("mirror","1");
            permissions.Clear();
            permissions.Add("capability-context");
            if (readView) permissions.Add("view"); else ActivityId=null;
            BindDevices(new JArray(new JObject {
                ["id"]="mirror", ["version"]="1", ["deviceScope"]="scope", ["registered"]=true, ["online"]=true,
                ["contextGeneration"]="alpha"
            }));
            PublishMenu("mirror","1","skills",null,new JObject(),7);
            foreach (string generationId in new[] {"alpha","beta",null}) {
                // Resync invalidates the local offer, not the Host's revision high-water mark.
                if (readView && generationId=="alpha") ClearMenus();
                var scope = Bound("mirror","1").Frame("capability.context_scope",NewId());
                scope["contextGeneration"]=generationId;
                AcceptDevice(scope);
                PublishMenu("mirror","1","skills",null,new JObject());
            }
            return new JArray(sent);
        }

        public static string ReservationTrace()
        {
            var results = new JObject();
            foreach (string mode in new[] {"before","during","returned","denied","unknown","applied"})
                results[mode] = new CarrierClient().Exercise(mode);
            results["withView"] = new CarrierClient().Menus(true);
            results["withoutView"] = new CarrierClient().Menus(false);
            return results.ToString(Formatting.None);
        }
    }
}
