"""InsightForge CLI — entry point for the `insightforge` command."""

from __future__ import annotations

import shutil
import sys
from pathlib import Path
from typing import Optional

import typer
from rich.console import Console
from rich.table import Table

app = typer.Typer(
    name="insightforge",
    help="Local-first YouTube Knowledge Extractor — convert videos to structured notes.",
    add_completion=False,
)
console = Console()
err_console = Console(stderr=True)


@app.command("process")
def process(
    youtube_url: str = typer.Argument(..., help="YouTube video URL to process"),
    mode: str = typer.Option("local", "--mode", "-m", help="LLM mode: local | api"),
    detail: str = typer.Option("high", "--detail", "-d", help="Output detail: high | low"),
    frames: str = typer.Option("on", "--frames", help="Frame extraction: on | off"),
    html: str = typer.Option("off", "--html", help="Browsable HTML viewer export: on | off"),
    audio: Optional[float] = typer.Option(None, "--audio", help="Audio summary verbosity: 0.0 (exec summary) to 1.0 (full transcript). Omit to skip."),
    output_dir: Path = typer.Option(Path("./output"), "--output-dir", "-o", help="Output directory"),
    config: Optional[Path] = typer.Option(None, "--config", "-c", help="Path to config YAML"),
    model: Optional[str] = typer.Option(None, "--model", help="Override LLM model name"),
    verbose: bool = typer.Option(False, "--verbose", "-v", help="Enable DEBUG logging"),
) -> None:
    """Process a YouTube URL and produce structured Markdown notes."""
    from insightforge.models.video import VideoJob
    from insightforge.pipeline import run as pipeline_run, PipelineError

    if verbose:
        import logging
        logging.getLogger().setLevel(logging.DEBUG)

    job = VideoJob(
        url=youtube_url,
        mode=mode,
        detail=detail,
        frames_enabled=(frames.lower() == "on"),
        html_enabled=(html.lower() == "on"),
        audio_level=audio,
        output_dir=output_dir,
        config_path=config,
        model_override=model,
        verbose=verbose,
    )

    try:
        result = pipeline_run(job)
    except PipelineError as exc:
        err_console.print(f"[bold red]Error:[/bold red] {exc}")
        raise typer.Exit(code=1)
    except KeyboardInterrupt:
        err_console.print("\n[yellow]Interrupted.[/yellow]")
        raise typer.Exit(code=130)

    console.print(f"\n[bold green]Done![/bold green] Notes written to [cyan]{result.notes_path}[/cyan]")
    if result.frames_dir:
        frame_count = len(list(result.frames_dir.iterdir())) if result.frames_dir.exists() else 0
        console.print(f"Frames: [cyan]{result.frames_dir}[/cyan] ({frame_count} images)")
    if result.audio_path and result.audio_path.exists():
        console.print(f"Audio: [cyan]{result.audio_path}[/cyan]")
    if result.html_path and result.html_path.exists():
        console.print(f"HTML viewer: [cyan]{result.html_path}[/cyan]")
    console.print(f"Metadata: [cyan]{result.metadata_path}[/cyan]")


@app.command("package")
def package(
    output_dir: Path = typer.Argument(..., help="Existing InsightForge output directory (processed with --html on)"),
    out: Path = typer.Option(..., "--out", help="Directory to write lesson.json and assets/ into"),
    zip_file: Optional[Path] = typer.Option(None, "--zip", help="Also write the package as one .zip file for upload"),
) -> None:
    """Export a processed video as a lesson package: notes, transcript and stills, without the video."""
    from insightforge.storage.package import PackageError, build_package
    from insightforge.storage.quiz import QuizError, load_quiz

    try:
        lesson = build_package(output_dir, out, zip_path=zip_file)
    except (PackageError, QuizError) as exc:
        err_console.print(f"[red]{exc}[/red]")
        raise typer.Exit(code=1)
    total = sum(asset["bytes"] for asset in lesson["assets"])
    console.print(f"Wrote {out / 'lesson.json'}")
    if zip_file is not None:
        console.print(f"Wrote {zip_file}")
    console.print(
        f"{len(lesson['transcript'])} transcript lines, {len(lesson['sections'])} top-level sections, "
        f"{len(lesson['assets'])} assets ({total / 1_000_000:.1f} MB). The video streams from YouTube."
    )
    packaged_quiz = load_quiz(out)
    if packaged_quiz:
        console.print(f"Quiz: {len(packaged_quiz.get('practice', []))} practice and "
                      f"{len(packaged_quiz.get('graded', []))} graded questions (quiz.json).")
    else:
        console.print("No quiz.json in the output folder, so the lesson has no questions. `insightforge quiz` drafts one.")
    # The same rules the site applies on upload, so a package that exports also uploads.
    from insightforge.storage.check import check_package as run_check, format_report

    report = run_check(zip_file if zip_file is not None else out)
    if not report["ok"]:
        err_console.print(format_report(report, str(zip_file or out)), markup=False, highlight=False)
        raise typer.Exit(code=1)
    for finding in report["warnings"]:
        console.print(f"Note [{finding['code']}] {finding['path']}: {finding['message']}", markup=False, highlight=False)
    console.print("The package passes the upload check. `insightforge check-package --strict` also checks the quiz placement.")


@app.command("check-package")
def check_package_command(
    package_path: Path = typer.Argument(..., help="A lesson package: the .zip, or the folder holding lesson.json"),
    strict: bool = typer.Option(False, "--strict", help="Also apply the authoring gates: quiz present, placed and spread, section transcripts"),
    as_json: bool = typer.Option(False, "--json", help="Print the report as JSON"),
    lesson_id: Optional[str] = typer.Option(None, "--lesson-id", help="Also check the lesson ID you will upload under"),
) -> None:
    """Check a lesson package against the upload contract. Exits 0 only when nothing fails."""
    import json as json_module

    from insightforge.storage.check import check_package as run_check, format_report

    report = run_check(package_path, strict=strict, **({"lesson_id": lesson_id} if lesson_id is not None else {}))
    if as_json:
        typer.echo(json_module.dumps(report, ensure_ascii=False, indent=2))
    else:
        typer.echo(format_report(report, str(package_path)))
    if not report["ok"]:
        raise typer.Exit(code=1)


@app.command("transcript")
def transcript_command(
    video: str = typer.Argument(..., help="YouTube URL or 11-character video ID"),
    out: Path = typer.Option(..., "--out", help="File to write the transcript JSON to"),
    language: str = typer.Option("en", "--language", help="Caption language to ask YouTube for"),
    whisper: str = typer.Option("on", "--whisper", help="Transcribe the audio locally when YouTube has no captions: on | off"),
    whisper_model: str = typer.Option("base", "--whisper-model", help="faster-whisper model for the fallback"),
) -> None:
    """Fetch a video's timed transcript from YouTube's captions, without downloading the video."""
    from insightforge.captions import CaptionError, fetch_transcript, write_transcript

    try:
        document = fetch_transcript(video, language=language, allow_whisper=whisper.lower() == "on",
                                    whisper_model=whisper_model)
    except CaptionError as exc:
        err_console.print(f"[red]{exc}[/red]", markup=True)
        raise typer.Exit(code=1)
    write_transcript(document, out)
    origin = {"youtube_manual": "the uploader's captions", "youtube_auto": "YouTube's automatic captions",
              "whisper": "local transcription"}[document["source"]]
    console.print(f"Wrote {out}: {len(document['cues'])} lines from {origin}, "
                  f"{document['duration_seconds']:.0f} seconds of video.", markup=False, highlight=False)


@app.command("quiz")
def quiz(
    output_dir: Path = typer.Argument(..., help="Existing InsightForge output directory (processed with --html on)"),
    model_cli: str = typer.Option("claude", "--model-cli", help="Local model tool that writes the questions: claude or codex"),
    practice: int = typer.Option(4, "--practice", min=0, max=12, help="Practice questions shown beside the video"),
    graded: int = typer.Option(8, "--graded", min=0, max=20, help="Graded questions asked after the video"),
    pass_percent: int = typer.Option(75, "--pass-percent", min=1, max=100, help="Share of graded questions needed to pass"),
    force: bool = typer.Option(False, "--force", help="Replace an existing quiz.json"),
) -> None:
    """Draft practice and graded questions from the transcript with a local model, as quiz.json."""
    from insightforge.quizgen import QuizGenerationError, generate_quiz, run_model_cli
    from insightforge.storage.package import PackageError

    try:
        path, drafted = generate_quiz(output_dir, run_model_cli(model_cli), practice=practice, graded=graded,
                                      pass_percent=pass_percent, force=force)
    except (QuizGenerationError, PackageError) as exc:
        err_console.print(f"[red]{exc}[/red]")
        raise typer.Exit(code=1)
    console.print(f"Wrote {path}: {len(drafted['practice'])} practice and {len(drafted['graded'])} graded questions.")
    console.print("Read every question and answer before uploading. Edit quiz.json by hand, then run `insightforge package`.")


def _fail(problems: list[str]) -> None:
    for problem in problems:
        err_console.print(problem, markup=False, highlight=False)
    raise typer.Exit(code=1)


@app.command("lesson-init")
def lesson_init(
    video: str = typer.Argument(..., help="YouTube URL or 11-character video ID"),
    work: Path = typer.Option(..., "--work", help="Work folder to create for this lesson"),
    language: str = typer.Option("en", "--language", help="Caption language to ask YouTube for"),
    whisper: str = typer.Option("on", "--whisper", help="Transcribe locally when YouTube has no captions: on | off"),
) -> None:
    """Start a lesson: fetch the video's identity and timed transcript into a work folder."""
    from insightforge.authoring import AuthoringError, TRANSCRIPT_FILE, init_workspace
    from insightforge.captions import CaptionError

    try:
        source = init_workspace(video, work, language=language, allow_whisper=whisper.lower() == "on")
    except AuthoringError as exc:
        _fail(exc.problems)
    except CaptionError as exc:
        _fail([str(exc)])
    # typer.echo, not the Rich console: these lines are read by scripts and agents and must not be wrapped.
    typer.echo(f"{source['title']} ({source['channel']}), {source['duration_seconds']:.0f} s, "
               f"{len(source['cues'])} transcript lines from {source['source']}.")
    typer.echo(f"Read {work / TRANSCRIPT_FILE}, then write outline.json and quiz-draft.json beside it.")


@app.command("lesson-stills")
def lesson_stills(
    work: Path = typer.Argument(..., help="Work folder holding source.json and outline.json"),
) -> None:
    """Save a picture for every transcript line the outline asks a still for. Safe to run again after changing the outline."""
    from insightforge.authoring import AuthoringError, capture_stills

    try:
        written = capture_stills(work)
    except AuthoringError as exc:
        _fail(exc.problems)
    for path in written:
        typer.echo(str(path))
    removed = getattr(capture_stills, "removed", 0)
    typer.echo(f"{len(written)} stills captured" + (f", {removed} no longer in the outline deleted" if removed else "")
               + ". Look at each one before building." if written else "The outline asks for no stills.")


@app.command("lesson-build")
def lesson_build(
    work: Path = typer.Argument(..., help="Work folder holding source.json, outline.json and quiz-draft.json"),
    zip_file: Optional[Path] = typer.Option(None, "--zip", help="Where to write the upload zip (default: output/lessons/<title>-<youtube id>.zip)"),
    as_json: bool = typer.Option(False, "--json", help="Print the check report as JSON"),
) -> None:
    """Assemble the lesson package, zip it and check it strictly. Exits 0 only when the zip is ready to upload."""
    import json as json_module

    from insightforge.authoring import AuthoringError, build_lesson, explain_findings
    from insightforge.storage.check import format_report

    try:
        built = build_lesson(work, zip_path=zip_file)
    except AuthoringError as exc:
        _fail(exc.problems)
    report = built["report"]
    if as_json:
        typer.echo(json_module.dumps({**report, "zip": str(built["zip"])}, ensure_ascii=False, indent=2))
    else:
        typer.echo(format_report(report, str(built["zip"])))
        for line in explain_findings(report, built["quiz"]):
            typer.echo(line)
    if not report["ok"]:
        raise typer.Exit(code=1)
    if not as_json:
        placed = ", ".join(f"{q['id']} in {q['section_id']}" for q in built["quiz"]["practice"])
        typer.echo(f"Practice questions: {placed}.")
        if built["unasked"]:
            typer.echo(f"Sections that end without a practice question: {', '.join(built['unasked'])}. "
                       "Fine for an introduction or an outro.")
        typer.echo(f"Ready to upload: {built['zip']}")


@app.command("lesson-review")
def lesson_review(
    work: Path = typer.Argument(..., help="Work folder that `lesson-build` has already built"),
) -> None:
    """Print every question beside the transcript lines it rests on, to read before uploading."""
    from insightforge.authoring import AuthoringError, review_sheet

    try:
        typer.echo(review_sheet(work), nl=False)
    except AuthoringError as exc:
        _fail(exc.problems)


@app.command("studio-worker")
def studio_worker(
    site: str = typer.Option("http://127.0.0.1:4178", "--site", help="The academy site's address"),
    token_file: Path = typer.Option(Path("~/.insightforge/studio-worker.key"), "--token-file",
                                    help="File holding the worker key created in Studio"),
    model_cli: str = typer.Option("claude", "--model-cli", help="Local model tool that writes the drafts: claude or codex"),
    once: bool = typer.Option(False, "--once", help="Handle at most one waiting job, then exit"),
) -> None:
    """Draft, revise and build Lesson Studio jobs for the academy site, using a model tool on this machine."""
    import os

    from insightforge.quizgen import QuizGenerationError, run_model_cli
    from insightforge.studio_worker import StudioClient, WorkerError, run_worker

    token = os.environ.get("INSIGHTFORGE_STUDIO_KEY", "").strip()
    path = token_file.expanduser()
    if not token and path.is_file():
        token = path.read_text(encoding="utf-8").strip()
    if not token:
        _fail([f"No worker key. Create one on the site's Studio page and save it in {path} "
               "(or set INSIGHTFORGE_STUDIO_KEY)."])
    try:
        runner = run_model_cli(model_cli, timeout=900)
    except QuizGenerationError as exc:
        _fail([str(exc)])
    typer.echo(f"Watching {site} for Studio jobs, writing with `{model_cli}`. Press Ctrl-C to stop.")
    try:
        run_worker(StudioClient(site, token), runner, once=once, log=typer.echo)
    except WorkerError as exc:
        _fail([str(exc)])
    except KeyboardInterrupt:
        typer.echo("Stopped.")


@app.command("audio-summary")
def audio_summary(
    output_dir: Path = typer.Argument(..., help="Existing InsightForge output directory"),
    audio: float = typer.Option(0.5, "--audio", help="Audio summary verbosity: 0.0 (exec summary) to 1.0 (full transcript)."),
) -> None:
    """Generate an audio summary from an existing output directory."""
    from insightforge.audio import generate_audio_from_output_dir

    try:
        audio_path = generate_audio_from_output_dir(output_dir, audio)
    except Exception as exc:
        err_console.print(f"[bold red]Error:[/bold red] {exc}")
        raise typer.Exit(code=1)

    console.print(f"\n[bold green]Done![/bold green] Audio written to [cyan]{audio_path}[/cyan]")


@app.command("check")
def check() -> None:
    """Check that all required dependencies are available."""
    table = Table(title="InsightForge Dependency Check", show_header=True)
    table.add_column("Dependency", style="bold")
    table.add_column("Status")
    table.add_column("Details")

    checks = [
        ("ffmpeg", _check_binary("ffmpeg"), "Required for frame extraction"),
        ("yt-dlp", _check_binary("yt-dlp"), "Required for video download"),
        ("ollama", _check_ollama(), "Required for local LLM (mode=local)"),
        ("faster-whisper", _check_python_pkg("faster_whisper"), "Required for local transcription"),
        ("anthropic SDK", _check_python_pkg("anthropic"), "Required for mode=api"),
        ("openai SDK", _check_python_pkg("openai"), "Required for LMStudio support"),
        ("tiktoken", _check_python_pkg("tiktoken"), "Recommended for accurate token counts"),
    ]

    all_ok = True
    for name, ok, detail in checks:
        status = "[green]OK[/green]" if ok else "[red]MISSING[/red]"
        table.add_row(name, status, detail)
        if not ok:
            all_ok = False

    console.print(table)

    if not all_ok:
        console.print("\n[yellow]Some dependencies are missing. See README for installation instructions.[/yellow]")
        raise typer.Exit(code=1)
    else:
        console.print("\n[bold green]All dependencies found.[/bold green]")


def _check_binary(name: str) -> bool:
    return shutil.which(name) is not None


def _check_python_pkg(name: str) -> bool:
    try:
        __import__(name)
        return True
    except ImportError:
        return False


def _check_ollama() -> bool:
    try:
        import httpx
        response = httpx.get("http://localhost:11434/api/tags", timeout=3.0)
        return response.status_code == 200
    except Exception:
        return False


def main() -> None:
    app()


if __name__ == "__main__":
    main()
