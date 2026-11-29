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
