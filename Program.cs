using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Text.Json.Serialization;
using JulSparet.Game;
using JulSparet.Hubs;

// 5080 unless JULSPARET_PORT says otherwise (handy for a second copy while testing).
var port = int.TryParse(Environment.GetEnvironmentVariable("JULSPARET_PORT"), out var p) ? p : 5080;

var builder = WebApplication.CreateBuilder(args);
builder.WebHost.UseUrls($"http://0.0.0.0:{port}");
builder.Services
    .AddSignalR()
    .AddJsonProtocol(o => o.PayloadSerializerOptions.Converters.Add(new JsonStringEnumConverter()));
builder.Services.AddSingleton<GameEngine>();

var app = builder.Build();

app.UseDefaultFiles();
// No caching: a phone that loaded an older script must get the new one on reload.
app.UseStaticFiles(new StaticFileOptions
{
    OnPrepareResponse = ctx => ctx.Context.Response.Headers.CacheControl = "no-store",
});
// Question pictures live beside the quiz file, in content/images, and are served as /media/<name>.
var images = Path.Combine(app.Environment.ContentRootPath, "content", "images");
Directory.CreateDirectory(images);
app.UseStaticFiles(new StaticFileOptions
{
    FileProvider = new Microsoft.Extensions.FileProviders.PhysicalFileProvider(images),
    RequestPath = "/media",
    OnPrepareResponse = ctx => ctx.Context.Response.Headers.CacheControl = "no-store",
});
app.MapHub<GameHub>("/hub");
// Every answer as a file, for the host only: a copy to keep if something goes wrong.
app.MapGet("/export", (string? pin, GameEngine game) =>
    game.CheckPin(pin)
        ? Results.File(System.Text.Encoding.UTF8.GetPreamble().Concat(System.Text.Encoding.UTF8.GetBytes(game.Export())).ToArray(),
            "text/csv; charset=utf-8", $"julsparet-svar-{DateTime.Now:yyyyMMdd-HHmm}.csv")
        : Results.Unauthorized());

var engine = app.Services.GetRequiredService<GameEngine>();
var lanIp = FindLanIp();
engine.LanUrl = $"http://{lanIp ?? "localhost"}:{port}";

Console.WriteLine();
Console.WriteLine("  JulSpåret är igång");
Console.WriteLine($"  Spelledare:  http://localhost:{port}/host.html?pin={engine.HostPin}");
Console.WriteLine($"  Lagens adress (via QR-koderna i spelledarvyn):  {engine.LanUrl}");
Console.WriteLine($"  PIN för spelledarvyn:  {engine.HostPin}");
Console.WriteLine();

app.Run();

// The first IPv4 address on an adapter that has a gateway, i.e. the one on the wifi.
static string? FindLanIp() =>
    NetworkInterface.GetAllNetworkInterfaces()
        .Where(n => n.OperationalStatus == OperationalStatus.Up
                    && n.NetworkInterfaceType != NetworkInterfaceType.Loopback
                    && n.GetIPProperties().GatewayAddresses.Any(g => g.Address.AddressFamily == AddressFamily.InterNetwork))
        .SelectMany(n => n.GetIPProperties().UnicastAddresses)
        .Where(a => a.Address.AddressFamily == AddressFamily.InterNetwork)
        .Select(a => a.Address.ToString())
        .FirstOrDefault();
