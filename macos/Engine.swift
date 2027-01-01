import Foundation

/// Own both processes so closing the window always stops the live poller as
/// well as the HTTP server. No session files are written into the signed app.
@MainActor
final class Engine {
    private let executable = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/cyte")
    private let directory = Bundle.main.resourceURL!.appendingPathComponent("dashboard")
    private let session = FileManager.default.temporaryDirectory
        .appendingPathComponent("Monocyte-\(UUID().uuidString)", isDirectory: true)
    private var jobs: [Process] = []
    var onExit: ((String) -> Void)?

    private func start(_ arguments: [String]) throws -> Process {
        let job = Process()
        job.executableURL = executable
        job.arguments = arguments
        job.currentDirectoryURL = session
        var env = ProcessInfo.processInfo.environment
        env["TMPDIR"] = session.path
        job.environment = env
        job.standardInput = FileHandle.nullDevice
        job.standardOutput = FileHandle.nullDevice
        try job.run()
        jobs.append(job)
        return job
    }

    private func watch(_ job: Process, name: String) {
        job.terminationHandler = { [weak self] job in
            DispatchQueue.main.async {
                guard let self, self.jobs.contains(job) else { return }
                self.onExit?(name)
            }
        }
    }

    func launch() async throws -> URL {
        try FileManager.default.createDirectory(at: session, withIntermediateDirectories: false,
                                                attributes: [.posixPermissions: 0o700])
        let config = URLSessionConfiguration.ephemeral
        config.connectionProxyDictionary = [:]
        config.timeoutIntervalForRequest = 0.5
        let http = URLSession(configuration: config)
        defer { http.invalidateAndCancel() }

        // Prefer the documented URL. If it is taken, never connect the window
        // to that service or stop it. Try another port with our own server.
        for attempt in 0..<5 {
            try Task.checkCancellation()
            let port = attempt == 0 ? 8756 : Int.random(in: 49152...65535)
            let base = URL(string: "http://127.0.0.1:\(port)/")!
            let server = try start(["serve", "--no-open", "--port", String(port),
                                    "--dir", directory.path, "--live-dir", session.path])
            for _ in 0..<50 {
                try await Task.sleep(for: .milliseconds(75))
                if !server.isRunning { break }
                guard let (data, response) = try? await http.data(from: base.appendingPathComponent("api/health")),
                      (response as? HTTPURLResponse)?.statusCode == 200,
                      let info = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                      info["ok"] as? Bool == true, info["local_only"] as? Bool == true,
                      info["port"] as? Int == port, let path = info["cytePath"] as? String,
                      URL(fileURLWithPath: path).resolvingSymlinksInPath() == executable.resolvingSymlinksInPath(),
                      server.isRunning else { continue }
                try Task.checkCancellation()
                let feed = try start(["live", "--out", session.path, "--quiet"])
                watch(server, name: "Dashboard server")
                watch(feed, name: "Live feed")
                return base
            }
            if server.isRunning { server.terminate() }
            server.waitUntilExit()
            jobs.removeAll { $0 === server }
        }
        throw NSError(domain: "Monocyte", code: 1, userInfo: [
            NSLocalizedDescriptionKey: "The local dashboard did not start. Check whether local connections are blocked."
        ])
    }

    func stop() {
        onExit = nil
        for job in jobs where job.isRunning { job.terminate() }
        for job in jobs { job.waitUntilExit() }
        jobs.removeAll()
        try? FileManager.default.removeItem(at: session)
    }
}
