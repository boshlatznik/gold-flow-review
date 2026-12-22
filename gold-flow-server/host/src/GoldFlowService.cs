using System.ServiceProcess;

namespace GoldFlow.Server
{
    /// <summary>The Windows service (docs/specs/gold-flow-server.md §2): GoldFlowServer, NT SERVICE\GoldFlowServer, Automatic (Delayed).</summary>
    public sealed class GoldFlowService : ServiceBase
    {
        readonly HostOptions options;
        HostRuntime runtime;

        public GoldFlowService(HostOptions options)
        {
            this.options = options;
            ServiceName = options.ServiceName;
            CanStop = true;
            CanShutdown = true;
            CanPauseAndContinue = false;
            // our own Event Log source writes start and stop; the default would use the service name as a second source
            AutoLog = false;
        }

        protected override void OnStart(string[] args)
        {
            runtime = new HostRuntime(options);
            runtime.Start();
        }

        protected override void OnStop()
        {
            RequestAdditionalTime(20000);
            if (runtime != null) runtime.Stop();
            runtime = null;
        }

        protected override void OnShutdown()
        {
            OnStop();
        }
    }
}
