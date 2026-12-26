using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace Perspectra.Carrier
{
    public sealed partial class CarrierClient
    {
        public sealed class Invocation
        {
            public readonly string Capability,Version,Scope,Method,ActionId,ActivityId,Actor;
            public readonly JObject Arguments;
            public JArray ExpectedContext=>(JArray)expected?.DeepClone();
            internal readonly JArray expected;
            internal Invocation(Binding binding,JObject frame)
            {
                Capability=binding.Id;Version=binding.Version;Scope=binding.Scope;
                Method=(string)frame["method"];ActionId=(string)frame["actionId"];Actor=(string)frame["actorId"];
                Arguments=(JObject)(frame["arguments"] as JObject)?.DeepClone();
                ActivityId=(string)Arguments?["activityId"];
                expected=(JArray)(frame["expectedContext"] as JArray)?.DeepClone();
            }
        }
        internal sealed class Binding
        {
            public string Id,Version,Scope,ContextGeneration;
            public JObject Frame(string type,string id)=>new JObject{["type"]=type,["id"]=id,
                ["capabilityId"]=Id,["version"]=Version,["deviceScope"]=Scope};
        }
        sealed class Handler {public Func<Invocation,JObject> Effect;public bool Queued;}
        sealed class Job
        {
            public Invocation Call;public Handler Handler;public JObject Terminal;
            public string Check,Ack;public bool Delivered,Denied,Attempted;
            public int Generation,Checks,Receipts;public long MenuEpoch;
            public double Deadline,NextCheck,NextReceipt;
        }
        sealed class Menu {public string Activity,Generation;public long Revision,Epoch;}
        readonly Dictionary<string,Dictionary<string,Handler>> advertised=new Dictionary<string,Dictionary<string,Handler>>();
        readonly Dictionary<string,Binding> bindings=new Dictionary<string,Binding>();
        readonly Dictionary<(string,string),Dictionary<string,Job>> ledgers=
            new Dictionary<(string,string),Dictionary<string,Job>>();
        readonly Dictionary<(string,string,string),Menu> menus=new Dictionary<(string,string,string),Menu>();
        readonly Dictionary<string,string> contexts=new Dictionary<string,string>(),observations=new Dictionary<string,string>();
        long menuEpoch;
        public event Action<Invocation> DeviceReserved;
        public event Action<Invocation,JObject> TerminalRecorded;
        public event Action<string,string> MenuDelivered;
        public event Action<string,string,bool> MenuScopeChanged;
        public event Action<JObject> ReceiptDelivered,ObservationDelivered;

        public void AdvertiseCapability(string id,string version)
        {
            if(socket!=null)throw new InvalidOperationException("Advertise capabilities before connecting");
            if(!Key(id)||!Key(version)||id.Contains("@")||version.Contains("@"))
                throw new ArgumentException("Invalid capability identity");
            string key=id+"@"+version;
            if(!advertised.ContainsKey(key))advertised[key]=new Dictionary<string,Handler>();
        }
        public void RegisterHandler(string id,string version,string method,bool queued,Func<Invocation,JObject> handler)
        {
            if(!Key(method)||handler==null)throw new ArgumentException("Invalid capability handler");
            AdvertiseCapability(id,version);
            advertised[id+"@"+version].Add(method,new Handler{Effect=handler,Queued=queued});
        }
        Dictionary<string,Job> Jobs(Binding b)=>ledgers[(b.Id+"@"+b.Version,b.Scope)];
        Binding Bound(string id,string v)=>bindings.TryGetValue(id+"@"+v,out var row)?row:null;
        public string DeviceScope(string id,string v)=>Bound(id,v)?.Scope;
        Dictionary<string,Job> ActiveOrLast(string id,string v)
        {
            var b=Bound(id,v);
            if(b!=null)return Jobs(b);
            return ledgers.Count(x=>x.Key.Item1==id+"@"+v)==1
                ?ledgers.First(x=>x.Key.Item1==id+"@"+v).Value:null;
        }
        public int PendingReservations(string id,string v)=>ActiveOrLast(id,v)?.Count??0;
        public int DeniedReservations(string id,string v)=>ActiveOrLast(id,v)?.Values.Count(x=>x.Denied)??0;
        public int AcknowledgedReceipts(string id,string v)=>ActiveOrLast(id,v)?.Values.Count(x=>x.Delivered)??0;
        void BindDevices(JArray values)
        {
            foreach(var row in (values??new JArray()).OfType<JObject>()){
                string id=(string)row["id"],v=(string)row["version"],scope=(string)row["deviceScope"],identity=id+"@"+v;
                if(!advertised.ContainsKey(identity)||!Key(scope)||(bool?)row["registered"]!=true||
                    (bool?)row["online"]!=true)continue;
                var key=(identity,scope);
                if(!ledgers.ContainsKey(key)){
                    if(ledgers.Count>=16)continue;
                    ledgers.Add(key,new Dictionary<string,Job>());
                }
                var binding=bindings[identity]=new Binding{Id=id,Version=v,Scope=scope,
                    ContextGeneration=(string)row["contextGeneration"]};
                foreach(var job in Jobs(binding).Values){
                    job.Check=job.Ack=null;job.Checks=job.Receipts=0;job.NextCheck=job.NextReceipt=0;
                }
            }
        }
        void ClearMenus()
        {
            // A view resync invalidates offers, but the Host still remembers this mount's revisions.
            ++menuEpoch;if(!IsOnline)menus.Clear();
            contexts.Clear();observations.Clear();
        }
        void ChangeMenuScope(Binding b,string next)
        {
            if(!permissions.Contains("capability-context")||b.ContextGeneration==next)return;
            b.ContextGeneration=next;
            foreach(var key in menus.Keys.Where(x=>x.Item1==b.Id+"@"+b.Version).ToArray())menus.Remove(key);
            foreach(var id in contexts.Where(x=>x.Value==b.Scope).Select(x=>x.Key).ToArray())contexts.Remove(id);
            MenuScopeChanged?.Invoke(b.Id,b.Version,Key(next));
        }
        public long NextMenuRevision(string id,string version,string key,string actor)
            =>menus.TryGetValue((id+"@"+version,key,actor),out var menu)?menu.Revision+1:1;
        public string PublishMenu(string id,string v,string key,string actor,JObject value,long? revision=null)
        {
            var b=Bound(id,v);bool withView=permissions.Contains("view");string activity=withView?ActivityId:null;
            if(!permissions.Contains("capability-context")||b==null||!Key(b.ContextGeneration)||
                (withView&&activity==null)||!Key(key)||value==null||
                (actor!=null&&!Key(actor))||Utf8.GetByteCount(value.ToString(Formatting.None))>16*1024)return null;
            var index=(id+"@"+v,key,actor);
            long minimum=NextMenuRevision(id,v,key,actor),rev=revision??minimum;string request=NewId();
            if(rev<minimum||rev>9007199254740991L){MenuDelivered?.Invoke(request,"stale");return request;}
            if((!menus.ContainsKey(index)&&menus.Count>=128)||contexts.Count>=128)return null;
            var frame=b.Frame("capability.context",request);frame["key"]=key;
            frame["contextGeneration"]=b.ContextGeneration;
            if(withView)frame["expectedActivityId"]=activity;
            if(actor!=null)frame["characterId"]=actor;
            frame["revision"]=rev;frame["value"]=value.DeepClone();
            if(!Send(frame))return null;
            contexts.Add(request,b.Scope);
            menus[index]=new Menu{Activity=activity,Revision=rev,Generation=b.ContextGeneration,Epoch=menuEpoch};
            return request;
        }
        public string SubmitObservation(string id,string v,JObject observation)
        {
            var b=Bound(id,v);
            if(!permissions.Contains("capabilities")||b==null||observation==null||observations.Count>=128)return null;
            string request=NewId();var frame=b.Frame("world.observe",request);frame["observation"]=observation.DeepClone();
            if(!Send(frame))return null;
            observations.Add(request,b.Scope);return request;
        }
        static double ContextDeadline(JToken raw,double now)
        {
            if(raw==null)return double.PositiveInfinity;
            if(!(raw is JArray values)||values.Count>16)return double.NegativeInfinity;
            double deadline=double.PositiveInfinity;
            foreach(var token in values){
                if(!(token is JObject row)||row["validForMs"]?.Type!=JTokenType.Integer||
                    (long)row["validForMs"]<1||(long)row["validForMs"]>60000)return double.NegativeInfinity;
                deadline=Math.Min(deadline,now+(long)row["validForMs"]/1000d);
            }
            return deadline;
        }
        bool Match(Invocation call)=>call.expected==null||call.expected.Count==0||
            (ActivityId==call.ActivityId&&call.expected.All(row=>row is JObject claim&&
                (string)claim["activityId"]==call.ActivityId&&(string)claim["key"] is string key&&
                menus.TryGetValue((call.Capability+"@"+call.Version,key,(string)claim["characterId"]),out var menu)&&
                menu.Activity==call.ActivityId&&menu.Epoch==menuEpoch&&
                (string)claim["contextGeneration"]==menu.Generation&&(long?)claim["revision"]==menu.Revision));
        void AcceptDevice(JObject frame)
        {
            string request=(string)frame["id"],type=(string)frame["type"];
            var b=Bound((string)frame["capabilityId"],(string)frame["version"]);
            if(b==null||(string)frame["deviceScope"]!=b.Scope||!Key(request))return;
            var jobs=Jobs(b);
            switch(type){
                case "capability.invoke":Reserve(b,frame);break;
                case "capability.context_scope":ChangeMenuScope(b,(string)frame["contextGeneration"]);break;
                case "capability.context_ack":
                    if(contexts.TryGetValue(request,out var c)&&c==b.Scope){
                        contexts.Remove(request);MenuDelivered?.Invoke(request,(string)frame["admission"]);
                    }break;
                case "world.observe_ack":
                    if(observations.TryGetValue(request,out var o)&&o==b.Scope){
                        observations.Remove(request);ObservationDelivered?.Invoke((JObject)frame.DeepClone());
                    }break;
                case "capability.queued_result":
                    var job=jobs.Values.FirstOrDefault(x=>x.Check==request);
                    if(job==null||job.Terminal!=null||job.Attempted)return;
                    job.Check=null;
                    if((bool?)frame["queued"]==false){job.Denied=true;return;}
                    if((bool?)frame["queued"]==true)Apply(job);
                    break;
                case "capability.receipt_ack":
                    var done=jobs.Values.FirstOrDefault(x=>x.Ack==request);
                    if(done==null)return;
                    done.Ack=null;
                    string admission=(string)frame["admission"];
                    if(admission=="accepted"||admission=="duplicate")done.Delivered=true;
                    ReceiptDelivered?.Invoke((JObject)frame.DeepClone());break;
            }
        }
        void Reserve(Binding b,JObject frame)
        {
            var call=new Invocation(b,frame);
            var answer=b.Frame("capability.result",(string)frame["id"]);
            answer["completion"]="rejected";answer["data"]=JValue.CreateNull();
            if(permissions.Contains("capabilities")&&Key(call.Method)&&call.Arguments!=null&&
                advertised[b.Id+"@"+b.Version].TryGetValue(call.Method,out var handler)){
                if(!handler.Queued){
                    try{
                        var read=handler.Effect(call);
                        if(read!=null){answer["completion"]="completed";answer["data"]=read.DeepClone();}
                    }catch(Exception){/* read refusal, never return native details */}
                }else if(Key(call.ActionId)&&Key(call.ActivityId)){
                    var jobs=Jobs(b);double deadline=ContextDeadline(frame["expectedContext"],Now);
                    if(!jobs.TryGetValue(call.ActionId,out var job)&&jobs.Count<512&&deadline>Now&&
                        Match(call)&&ActivityId==call.ActivityId){
                        job=new Job{Call=call,Handler=handler,Generation=generation,MenuEpoch=menuEpoch,Deadline=deadline};
                        jobs.Add(call.ActionId,job);DeviceReserved?.Invoke(call);
                    }
                    if(job!=null&&job.Call.Method==call.Method&&job.Call.Actor==call.Actor&&
                        JToken.DeepEquals(job.Call.Arguments,call.Arguments)&&JToken.DeepEquals(job.Call.expected,call.expected)){
                        answer["completion"]="queued";answer["data"]=new JObject{["queued"]=true};
                        if(job.Terminal!=null){job.Delivered=false;job.Receipts=0;job.NextReceipt=0;}
                    }
                }
            }
            if(IsOnline&&Bound(b.Id,b.Version)==b)Send(answer);
        }
        void Apply(Job job)
        {
            // A failing callback might already have acted. Mark before calling and keep it unresolved on error.
            job.Attempted=true;JObject terminal;
            if(job.Generation!=generation||ActivityId!=job.Call.ActivityId||job.MenuEpoch!=menuEpoch||
                job.Deadline<=Now||!Match(job.Call))
                terminal=new JObject{["outcome"]="not-executed",["text"]="The device offer expired or its activity or connection changed."};
            else{try{terminal=job.Handler.Effect(job.Call);}catch(Exception){return;}}
            if(terminal==null||((string)terminal["outcome"]!="applied"&&(string)terminal["outcome"]!="not-executed"))return;
            job.Terminal=(JObject)terminal.DeepClone();job.Terminal["actionId"]=job.Call.ActionId;job.NextReceipt=Now;
            TerminalRecorded?.Invoke(job.Call,(JObject)job.Terminal.DeepClone());
        }
        public void ReplayReceipts(string id,string v)
        {
            var b=Bound(id,v);if(b==null)return;
            foreach(var job in Jobs(b).Values.Where(x=>x.Terminal!=null)){
                job.Delivered=false;job.Receipts=0;job.NextReceipt=0;
            }
        }
        static double Backoff(int n)=>Math.Min(4d,.25d*Math.Pow(2d,n));
        public void Pump()
        {
            if(!IsOnline)return;
            double now=Now;
            PumpInputRecovery(now);
            foreach(var b in bindings.Values.ToArray())foreach(var job in Jobs(b).Values.ToArray()){
                if(job.Terminal!=null){
                    if(job.Delivered||job.Receipts>=6||job.NextReceipt>now)continue;
                    var frame=b.Frame("capability.receipt",NewId());frame["receipt"]=job.Terminal.DeepClone();
                    if(Send(frame)){job.Ack=(string)frame["id"];job.NextReceipt=now+Backoff(job.Receipts++);}
                }else if(!job.Attempted&&job.Checks<10&&job.NextCheck<=now){
                    // Query the original queue even after exit. Only a confirmed job can produce a receipt.
                    var frame=b.Frame("capability.queued_check",NewId());
                    frame["actionId"]=job.Call.ActionId;frame["method"]=job.Call.Method;frame["activityId"]=job.Call.ActivityId;
                    if(Send(frame)){job.Check=(string)frame["id"];job.NextCheck=now+Backoff(job.Checks++);}
                }
            }
        }
    }
}
