using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net.WebSockets;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace Perspectra.Carrier
{
    // Use one owning synchronization context (Unity's main thread).
    public sealed partial class CarrierClient : IDisposable
    {
        public sealed class Grant
        {
            public readonly string Url, Token, Instance, World, Branch, Player;
            public Grant(string url,string token,string instance,string world,string branch,string player)
            {
                Url=url;Token=token;Instance=instance;World=world;Branch=branch;Player=player;
            }
            internal bool Same(Grant other) => other!=null && Url==other.Url && Token==other.Token &&
                Instance==other.Instance && World==other.World && Branch==other.Branch && Player==other.Player;
            internal Uri Address()
            {
                if (Url==null || !Regex.IsMatch(Url,@"^ws://127\.0\.0\.1:[0-9]{1,5}/carrier/v1\z") ||
                    !Uri.TryCreate(Url,UriKind.Absolute,out var uri) || uri.Port<1 || Token==null ||
                    !Regex.IsMatch(Token,@"^[0-9a-f]{64}\z") || !new[] {Instance,World,Branch,Player}.All(Key))
                    throw new ArgumentException("Invalid local Carrier grant");
                return uri;
            }
        }

        public event Action Ready, Disconnected;
        public event Action<JObject,string[]> ViewChanged;
        public event Action<JObject> InputChanged;
        public event Action<JArray> PresentationChanged;
        readonly HashSet<string> archetypePool = new HashSet<string>();
        bool presentationEnabled, presentationReady;
        public JArray Presentation {get;private set;} = new JArray();
        public bool HasPresentation {get;private set;}
        public void EnablePresentation(IEnumerable<string> localArchetypes)
        {
            var ids=localArchetypes.Distinct(StringComparer.Ordinal).ToArray();
            if(ids.Length>16||ids.Any(id=>id==null||!Regex.IsMatch(id,@"^[a-z][a-z0-9.-]{0,39}\z")))
                throw new ArgumentException("Invalid local presentation archetypes");
            archetypePool.Clear(); foreach(var id in ids)archetypePool.Add(id);
            presentationEnabled=true;
            if(IsOnline)SubscribePresentation();
        }
        void SubscribePresentation()=>Send(new JObject{
            ["type"]="presentation.subscribe",["version"]=1,["archetypes"]=new JArray(archetypePool)
        });
        void ClearPresentation()
        {
            HasPresentation=false;
            if(Presentation.Count==0)return;
            Presentation=new JArray();PresentationChanged?.Invoke(new JArray());
        }
        void AcceptPresentation(JObject frame)
        {
            if(!presentationReady||resync||view==null||(long?)frame["version"]!=1||
                (string)frame["viewEpoch"]!=viewEpoch||(long?)frame["viewVersion"]!=version||
                !(frame["entities"] is JArray entities)||entities.Count>32)return;
            string scene=(string)view.SelectToken("scene.locationId");
            var recipients=(view.SelectToken("scene.recipients") as JArray??new JArray())
                .OfType<JObject>().Select(row=>(string)row["id"]).ToHashSet();
            var valid=new JArray();
            foreach(var row in entities.OfType<JObject>()){
                string id=(string)row["entityId"],kind=(string)row["kind"],asset=(string)row["visualArchetypeId"];
                if((kind=="location"?id==scene:kind=="character"&&recipients.Contains(id))&&Key(id)&&
                    asset!=null&&Regex.IsMatch(asset,@"^[a-z][a-z0-9.-]{0,39}\z"))
                    valid.Add(new JObject{["entityId"]=id,["kind"]=kind,["visualArchetypeId"]=asset,["fallback"]=!archetypePool.Contains(asset)});
            }
            HasPresentation=true;
            if(JToken.DeepEquals(valid,Presentation))return;
            Presentation=valid;PresentationChanged?.Invoke((JArray)valid.DeepClone());
        }
        public bool IsOnline {get;private set;}
        public bool MayInput => IsOnline && permissions.Contains("player-input");
        public string ConnectionEpoch {get;private set;}
        public int LastFrameBytes {get;private set;}
        public JObject CurrentView => (JObject)view?.DeepClone();
        public long ViewVersion => version;
        public string ActivityId => !resync && (bool?)view?.SelectToken("activity.active")==true
            ? (string)view.SelectToken("activity.id"):null;
        const int Limit=256*1024;
        public static readonly UTF8Encoding Utf8=new UTF8Encoding(false,true);
        static string NewId()=>Guid.NewGuid().ToString("N");
        static bool Key(string value)=>!string.IsNullOrWhiteSpace(value)&&value.Length<=256&&!value.Any(char.IsControl);
        static bool WireId(string value)=>value!=null&&Regex.IsMatch(value,@"^[A-Za-z0-9:-]{1,60}\z");
        static double Now=>Stopwatch.GetTimestamp()/(double)Stopwatch.Frequency;
        sealed class Input {
            public string Kind;
            public JObject Payload, Result;
            public int Recovery=6;
            public double NextQuery;
        }
        readonly Dictionary<string,Input> inputs=new Dictionary<string,Input>();
        readonly HashSet<string> retired=new HashSet<string>(), permissions=new HashSet<string>();
        readonly string clientName,clientVersion;
        Grant grant;
        ClientWebSocket socket;
        CancellationTokenSource life;
        Task writes=Task.CompletedTask;
        int generation,queuedBytes;
        bool disposed,resync;
        JObject view;
        string viewEpoch;
        long version;

        public CarrierClient(string name,string clientVersion="0.1.0")
        {
            if(!Key(name)||name.Length>80||!Key(clientVersion)||clientVersion.Length>80)
                throw new ArgumentException("Invalid Carrier client identity");
            clientName=name;this.clientVersion=clientVersion;
        }
        public void Connect(Grant next)
        {
            if(disposed)throw new ObjectDisposedException(nameof(CarrierClient));
            if(next==null)throw new ArgumentNullException(nameof(next));
            var uri=next.Address();
            Disconnect();
            if(!next.Same(grant)){
                foreach(var entry in inputs){
                    retired.Add(entry.Key);
                    if(!Final(entry.Value.Result))InputChanged?.Invoke(Unknown(entry.Key));
                }
                inputs.Clear();
            }
            grant=next;Run(uri,next,++generation);
        }
        async void Run(Uri uri,Grant g,int current)
        {
            var client=socket=new ClientWebSocket();
            life=new CancellationTokenSource();
            var ct=life.Token;
            try {
                client.Options.SetRequestHeader("Authorization","Bearer "+g.Token);
                client.Options.SetRequestHeader("X-Perspectra-Instance",g.Instance);
                var buffer=new byte[8192];
                using(var handshake=CancellationTokenSource.CreateLinkedTokenSource(ct)){
                    handshake.CancelAfter(TimeSpan.FromSeconds(5));
                    await client.ConnectAsync(uri,handshake.Token);
                    if(current!=generation)return;
                    var hello=new JObject{
                        ["type"]="session.hello",["protocolVersion"]=1,["instanceId"]=g.Instance,["worldId"]=g.World,
                        ["branchId"]=g.Branch,["playerId"]=g.Player,["capabilities"]=new JArray(advertised.Keys),
                        ["client"]=new JObject{["name"]=clientName,["version"]=clientVersion}
                    };
                    var payload=Utf8.GetBytes(hello.ToString(Formatting.None));
                    await client.SendAsync(new ArraySegment<byte>(payload),WebSocketMessageType.Text,true,handshake.Token);
                    var first=await Read(client,buffer,handshake.Token);
                    if(first==null||current!=generation||!AcceptReady(first,g))return;
                }
                while(current==generation&&client.State==WebSocketState.Open&&!ct.IsCancellationRequested){
                    var next=await Read(client,buffer,ct);
                    if(next==null||current!=generation)break;
                    Receive(next);
                }
            } catch(Exception) {
                // Do not publish endpoint, credentials, or native error details.
            } finally {if(current==generation)Disconnect();client.Dispose();}
        }
        async Task<JObject> Read(ClientWebSocket client,byte[] buffer,CancellationToken ct)
        {
            using var message=new MemoryStream();
            WebSocketReceiveResult part;
            do {
                part=await client.ReceiveAsync(new ArraySegment<byte>(buffer),ct);
                if(part.MessageType==WebSocketMessageType.Close)return null;
                if(part.MessageType!=WebSocketMessageType.Text||message.Length+part.Count>Limit)
                    throw new InvalidDataException("Unsupported Carrier message");
                message.Write(buffer,0,part.Count);
            } while(!part.EndOfMessage);
            LastFrameBytes=(int)message.Length;
            return JObject.Parse(Utf8.GetString(message.ToArray()));
        }
        public void Disconnect()
        {
            ++generation;bool hadTransport=socket!=null;
            life?.Cancel();socket?.Abort();socket?.Dispose();socket=null;life?.Dispose();life=null;
            writes=Task.CompletedTask;queuedBytes=0;
            permissions.Clear();IsOnline=false;ConnectionEpoch=null;bindings.Clear();ClearMenus();
            view=null;viewEpoch=null;version=0;resync=false;
            presentationReady=false;ClearPresentation();
            if(hadTransport){ViewChanged?.Invoke(null,Array.Empty<string>());Disconnected?.Invoke();}
        }
        bool AcceptReady(JObject frame,Grant g)
        {
            if((string)frame["type"]!="session.ready"||(long?)frame["protocolVersion"]!=1||
                (string)frame["instanceId"]!=g.Instance||(string)frame["worldId"]!=g.World||
                (string)frame["branchId"]!=g.Branch||(string)frame["playerId"]!=g.Player||
                !(frame["permissions"] is JArray allowed)||!Key((string)frame["connectionEpoch"]))return false;
            ConnectionEpoch=(string)frame["connectionEpoch"];
            foreach(var permission in allowed.Values<string>())permissions.Add(permission);
            IsOnline=true;BindDevices(frame["capabilities"] as JArray);
            foreach(var entry in inputs.Values)if(!Final(entry.Result)){
                entry.Recovery=0;entry.NextQuery=Now;
            }
            if(presentationEnabled&&permissions.Contains("view"))SubscribePresentation();
            Ready?.Invoke();return true;
        }
        bool Send(JObject frame)
        {
            if(socket?.State!=WebSocketState.Open||life==null)return false;
            var bytes=Utf8.GetBytes(frame.ToString(Formatting.None));
            if(bytes.Length>Limit||queuedBytes+bytes.Length>2*Limit)return false;
            queuedBytes+=bytes.Length;
            writes=SendAfter(writes,socket,life.Token,generation,bytes);return true;
        }
        async Task SendAfter(Task previous,ClientWebSocket client,CancellationToken ct,int current,byte[] bytes)
        {
            try {
                await previous;
                if(current==generation&&!ct.IsCancellationRequested)
                    await client.SendAsync(new ArraySegment<byte>(bytes),WebSocketMessageType.Text,true,ct);
            } catch(Exception) { if(current==generation)client.Abort(); }
            finally {if(current==generation)queuedBytes-=bytes.Length;}
        }
        void Receive(JObject frame)
        {
            switch((string)frame["type"]){
                case "view.snapshot":case "view.patch":ApplyView(frame);break;
                case "presentation.ready":presentationReady=presentationEnabled&&(long?)frame["version"]==1;break;
                case "presentation.unavailable":presentationReady=false;ClearPresentation();break;
                case "presentation.snapshot":AcceptPresentation(frame);break;
                case "player.ack":case "player.result":case "player.status":AcceptInput(frame);break;
                default:AcceptDevice(frame);break;
            }
        }
        void ApplyView(JObject frame)
        {
            if(!IsOnline||!permissions.Contains("view"))return;
            string epoch=(string)frame["viewEpoch"],oldActivity=ActivityId;
            if((string)frame["type"]=="view.snapshot"){
                if(!Key(epoch)||(long?)frame["version"]!=1||!(frame["view"] is JObject snapshot))
                    throw new InvalidDataException("Invalid Carrier snapshot");
                if(viewEpoch!=null&&viewEpoch!=epoch)ClearMenus();
                ClearPresentation();view=snapshot;viewEpoch=epoch;version=1;resync=false;
                if(oldActivity!=ActivityId)ClearMenus();
                ViewChanged?.Invoke(CurrentView,view.Properties().Select(x=>x.Name).ToArray());return;
            }
            if(resync)return;
            if(view==null||epoch!=viewEpoch||(long?)frame["fromVersion"]!=version||
                (long?)frame["toVersion"]!=version+1||!(frame["patch"] is JObject patch)){
                ClearPresentation();RequestViewResync();return;
            }
            if(patch.Property("historyAppend")!=null&&(!(patch["historyAppend"] is JArray)||
                !(view["history"] is JArray)||patch.Property("history")!=null)){RequestViewResync();return;}
            if(patch.Property("scene")!=null)ClearPresentation();
            foreach(var field in patch.Properties()){
                if(field.Name=="historyAppend"){
                    var history=(JArray)view["history"];
                    foreach(var line in (JArray)field.Value)history.Add(line.DeepClone());
                    while(history.Count>256)history.RemoveAt(0);
                }else if(field.Value.Type==JTokenType.Null)view.Remove(field.Name);
                else view[field.Name]=field.Value.DeepClone();
            }
            ++version;
            if(oldActivity!=ActivityId)ClearMenus();
            ViewChanged?.Invoke(CurrentView,patch.Properties().Select(x=>x.Name).ToArray());
        }
        public bool RequestViewResync()
        {
            if(!IsOnline||resync||!permissions.Contains("view"))return false;
            resync=true;view=null;ClearMenus();ViewChanged?.Invoke(null,Array.Empty<string>());
            if(Send(new JObject{["type"]="view.resync"}))return true;
            Disconnect();return false;
        }
        static JObject Unknown(string id)=>new JObject{["inputId"]=id,["state"]="unknown",["committed"]=false};
        // An action can be durably committed while its response is still pending.
        static bool Final(JObject result)=>result!=null&&((string)result["state"]=="complete"||(string)result["state"]=="failed");
        public JObject InputResult(string id)=>id!=null&&inputs.TryGetValue(id,out var entry)
            ?(JObject)entry.Result?.DeepClone():retired.Contains(id)?Unknown(id):null;
        public string Speak(string text,JObject options=null,string inputId=null)
        {
            var args=(JObject)options?.DeepClone()??new JObject();args["text"]=text;
            return SubmitInput("speak",args,inputId);
        }
        public string Perform(string optionId,JObject options=null,string inputId=null)
        {
            var args=(JObject)options?.DeepClone()??new JObject();args["optionId"]=optionId;
            return SubmitInput("perform",args,inputId);
        }
        public string SubmitInput(string kind,JObject payload,string inputId=null)
        {
            string id=inputId??NewId();
            if(!MayInput||!WireId(id)||retired.Contains(id)||payload==null||(kind!="speak"&&kind!="perform"))return null;
            if(inputs.TryGetValue(id,out var previous))
                return previous.Kind==kind&&JToken.DeepEquals(previous.Payload,payload)&&QueryInput(id)?id:null;
            if(inputs.Count>=512)return null;
            var entry=new Input{Kind=kind,Payload=(JObject)payload.DeepClone()};
            if(!Send(new JObject{["type"]="player.input",["id"]=NewId(),["inputId"]=id,["kind"]=kind,
                ["payload"]=entry.Payload.DeepClone()}))return null;
            inputs.Add(id,entry);return id;
        }
        public bool QueryInput(string id)=>MayInput&&WireId(id)&&!retired.Contains(id)&&inputs.ContainsKey(id)&&
            Send(new JObject{["type"]="player.query",["id"]=NewId(),["inputId"]=id});
        void AcceptInput(JObject frame)
        {
            string id=(string)frame["inputId"];
            if(id==null||!inputs.TryGetValue(id,out var entry))return;
            if((string)frame["type"]!="player.ack"&&(!Final(entry.Result)||Final(frame)))entry.Result=frame;
            InputChanged?.Invoke((JObject)frame.DeepClone());
        }
        void PumpInputRecovery(double now)
        {
            foreach(var input in inputs)
                if(input.Value.Recovery<6&&!Final(input.Value.Result)&&input.Value.NextQuery<=now&&QueryInput(input.Key))
                    input.Value.NextQuery=now+0.25*(1<<input.Value.Recovery++);
        }
        public void Dispose()
        {
            if(disposed)return;
            disposed=true;Disconnect();
        }
    }
}
