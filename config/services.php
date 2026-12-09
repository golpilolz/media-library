<?php

use Golpilolz\MediaLibrary\Form\Type\GolpilolzMediaLibrarySingleType;
use Symfony\Component\DependencyInjection\Loader\Configurator\ContainerConfigurator;

use function Symfony\Component\DependencyInjection\Loader\Configurator\param;

// PHP rather than YAML: the bundle doesn't require symfony/yaml.
return static function (ContainerConfigurator $container): void {
    $services = $container->services()
        ->defaults()
            ->autowire()
            ->autoconfigure();

    // Controllers, form type and entity repositories (ServiceEntityRepository).
    $services->load('Golpilolz\\MediaLibrary\\', '../src/')
        ->exclude(['../src/Dto/', '../src/Entity/', '../src/GolpilolzMediaLibrary.php']);

    $services->set(GolpilolzMediaLibrarySingleType::class)
        ->arg('$defaultTheme', param('golpilolz_medialibrary.theme'))
        ->arg('$csrfProtection', param('golpilolz_medialibrary.security.csrf_protection'));
};
