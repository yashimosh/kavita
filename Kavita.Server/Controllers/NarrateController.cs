using System;
using System.Net.Http;
using System.Net.Http.Json;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging;

namespace Kavita.Server.Controllers;

/// <summary>
/// Read-aloud for the book reader. Forwards text to the narrate service (Kokoro TTS on the homeserver)
/// and returns the audio. Signed-in users only (BaseApiController is [Authorize]).
/// Set NARRATE_URL (e.g. http://100.124.222.46:8810) and NARRATE_TOKEN on the container; without them it reports disabled.
/// </summary>
public class NarrateController(ILogger<NarrateController> logger) : BaseApiController
{
    private const int MaxChars = 1200;
    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(60) };

    private static string? ServiceUrl => Environment.GetEnvironmentVariable("NARRATE_URL")?.TrimEnd('/');
    private static string? ServiceToken => Environment.GetEnvironmentVariable("NARRATE_TOKEN");
    private static bool Enabled => !string.IsNullOrWhiteSpace(ServiceUrl) && !string.IsNullOrWhiteSpace(ServiceToken);

    public record NarrateSpeakDto(string Text, string Voice, float Speed = 1.0f);

    /// <summary>
    /// Whether read-aloud is set up on this server
    /// </summary>
    [HttpGet("status")]
    public ActionResult<object> Status()
    {
        return Ok(new { enabled = Enabled });
    }

    /// <summary>
    /// Speak a short piece of text (one or a few sentences). Returns audio/mpeg.
    /// </summary>
    [HttpPost("speak")]
    public async Task<IActionResult> Speak([FromBody] NarrateSpeakDto dto, CancellationToken ct)
    {
        if (!Enabled) return NotFound();
        if (string.IsNullOrWhiteSpace(dto.Text) || dto.Text.Length > MaxChars) return BadRequest("text must be 1-1200 characters");

        using var request = new HttpRequestMessage(HttpMethod.Post, $"{ServiceUrl}/speak")
        {
            Content = JsonContent.Create(new { text = dto.Text, voice = dto.Voice, speed = Math.Clamp(dto.Speed, 0.5f, 2.0f) })
        };
        request.Headers.Add("X-Narrate-Token", ServiceToken);

        try
        {
            using var response = await Http.SendAsync(request, ct);
            if (!response.IsSuccessStatusCode)
            {
                logger.LogWarning("Narrate service returned {Status}", (int) response.StatusCode);
                return StatusCode(502);
            }
            var bytes = await response.Content.ReadAsByteArrayAsync(ct);
            Response.Headers.CacheControl = "private, max-age=604800";
            return File(bytes, "audio/mpeg");
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            return StatusCode(499);
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "Narrate service unreachable");
            return StatusCode(503);
        }
    }
}
