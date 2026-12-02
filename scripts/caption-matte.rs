#[path = "../src-tauri/src/caption_matte.rs"]
mod caption_matte;
#[path = "../src-tauri/src/subtitle_repair.rs"]
mod subtitle_repair;
fn main() {
    let args = std::env::args().skip(1).collect::<Vec<_>>();
    let result = (|| {
        if args.len() != 5 && args.len() != 6 {
            return Err(
                "Usage: caption-matte spec input.rgb output.rgba start fps [repair.rgba]"
                    .to_string(),
            );
        }
        let spec = caption_matte::read_spec(std::path::Path::new(&args[0]))?;
        let start = args[3].parse::<f64>().map_err(|e| e.to_string())?;
        let fps = args[4].parse::<f64>().map_err(|e| e.to_string())?;
        let result = caption_matte::process(
            std::path::Path::new(&args[1]),
            std::path::Path::new(&args[2]),
            &spec,
            start,
            fps,
        )?;
        if let Some(repair) = args.get(5) {
            subtitle_repair::process(
                std::path::Path::new(&args[1]),
                std::path::Path::new(&args[2]),
                std::path::Path::new(repair),
                &spec,
                fps,
            )?;
        }
        println!(
            "{} {} {} {}",
            result.bounds[0], result.bounds[1], result.bounds[2], result.bounds[3]
        );
        for (start, end) in result.spans {
            println!("{start} {end}");
        }
        Ok(())
    })();
    if let Err(e) = result {
        eprintln!("{e}");
        std::process::exit(1)
    }
}
