using System;
using System.Diagnostics;

namespace GoldFlow.Server
{
    /// <summary>
    /// The Windows Event Log, source "GOLD FLOW Server" in Application, where a customer's IT already looks (docs/specs/gold-flow-server.md
    /// §6): start, stop, crash, and every red line of the start check. Registering the source needs an administrator (the installer,
    /// stage 3, or `GoldFlowServer.exe register-eventlog`); writing never throws: a missing source must not stop the service.
    /// </summary>
    public static class EventLogSink
    {
        public const string Source = "GOLD FLOW Server";
        public const string LogName = "Application";

        public const int Started = 1000;
        public const int Stopped = 1001;
        public const int CoreExited = 1002;
        public const int PipeRefused = 1003;
        public const int RedCheck = 1100;

        /// <summary>Create the source if it is not there. Needs an administrator.</summary>
        public static void Register()
        {
            if (!EventLog.SourceExists(Source)) EventLog.CreateEventSource(new EventSourceCreationData(Source, LogName));
        }

        public static bool Write(EventLogEntryType type, int id, string message)
        {
            try
            {
                if (message != null && message.Length > 30000) message = message.Substring(0, 30000);
                EventLog.WriteEntry(Source, message, type, id);
                return true;
            }
            catch (Exception)
            {
                // not registered, or the log is full: the host log and the status pipe still carry it
                return false;
            }
        }
    }
}
