require "fastimage"

# Liquid filter that returns the width and height attributes of a local image,
# read from the image file at build time:
#
#   <img src="{{ image | relative_url }}" {{ image | image_size_attributes }}>
#
# Browsers use the attributes to reserve space before the image has loaded, so
# the text below it does not jump. Returns an empty string when the size is not
# known: an external URL, a format without a size, or a missing file. A missing
# file also logs a build warning, because the path is most likely a mistake.
module ImageSizeFilter
  EXTERNAL_URL = %r{\A(?:[a-z][a-z0-9+.-]*:|//)}i

  def image_size_attributes(image)
    raw = image.to_s
    if raw.match?(/[\x00-\x1f\x7f\\]/)
      Jekyll.logger.warn "Image size:", "#{raw.inspect} contains invalid characters and was skipped."
      return ""
    end

    path = raw.strip
    return "" if path.empty? || path.match?(EXTERNAL_URL)

    source_root = File.realpath(@context.registers[:site].source)
    candidate = File.expand_path(path.sub(%r{\A/+}, ""), source_root)
    prefix = source_root.end_with?("/") ? source_root : "#{source_root}/"

    unless candidate.start_with?(prefix)
      Jekyll.logger.warn "Image size:", "#{path} resolves outside the site source and was skipped."
      return ""
    end

    unless File.file?(candidate)
      Jekyll.logger.warn "Image size:", "#{path} is not a file, so no space is reserved for it. " \
                                        "Use the path as it is on disk, without URL encoding."
      return ""
    end

    resolved = File.realpath(candidate)
    unless resolved.start_with?(prefix)
      Jekyll.logger.warn "Image size:", "#{path} resolves via symlink outside the site source and was skipped."
      return ""
    end

    width, height = File.open(resolved, "rb") { |io| FastImage.size(io) }
    width && height ? %(width="#{width}" height="#{height}") : ""
  end
end

Liquid::Template.register_filter(ImageSizeFilter)
