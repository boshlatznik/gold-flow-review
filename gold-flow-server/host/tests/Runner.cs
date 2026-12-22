using System;
using System.Collections.Generic;

namespace GoldFlow.Server.Tests
{
    /// <summary>A small test runner: every test runs, a failure is printed with its reason, the exit code says whether all passed.</summary>
    public sealed class Runner
    {
        readonly List<string> failed = new List<string>();
        int passed;

        public void Run(string name, Action body)
        {
            try
            {
                body();
                passed++;
                Console.WriteLine("ok   " + name);
            }
            catch (Exception e)
            {
                failed.Add(name);
                Console.WriteLine("FAIL " + name + "\n     " + e.GetType().Name + ": " + e.Message.Replace("\n", "\n     ") + "\n" + e.StackTrace);
            }
        }

        public int Finish()
        {
            Console.WriteLine("passed " + passed + ", failed " + failed.Count + (failed.Count > 0 ? ": " + string.Join("; ", failed) : ""));
            return failed.Count == 0 ? 0 : 1;
        }
    }

    public static class Assert
    {
        public static void True(bool cond, string what)
        {
            if (!cond) throw new Exception("expected: " + what);
        }

        public static void Equal<T>(T expected, T actual, string what)
        {
            if (!EqualityComparer<T>.Default.Equals(expected, actual)) throw new Exception(what + ": expected <" + expected + ">, got <" + actual + ">");
        }

        public static void Contains(string needle, string hay, string what)
        {
            if (hay == null || !hay.Contains(needle)) throw new Exception(what + ": expected to contain <" + needle + ">, got <" + hay + ">");
        }

        public static void False(bool cond, string what)
        {
            if (cond) throw new Exception("expected not: " + what);
        }

        public static void NotNull(object value, string what)
        {
            if (value == null) throw new Exception(what + ": expected something, got nothing");
        }

        public static void Null(object value, string what)
        {
            if (value != null) throw new Exception(what + ": expected nothing, got <" + value + ">");
        }
    }
}
